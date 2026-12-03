import {
  OrchestratorMcpFailure,
  type OrchestrationV2Subagent,
  type OrchestrationV2ThreadShell,
  type ProviderInstanceId,
  type ServerProvider,
  type ThreadId,
} from "@ocean/contracts";
import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Semaphore from "effect/Semaphore";
import type { ProjectionRecordFilter } from "../orchestration-v2/ProjectionStore.ts";

const TEN_MINUTES_MS = 10 * 60 * 1_000;
const MAX_LINEAGE_HOPS = 32;

const API_AUTH_TYPES: ReadonlySet<string> = new Set([
  "apikey",
  "api-key",
  "gemini-api-key",
  "agent-platform",
  "bedrock",
  "vertex",
  "customendpoint",
]);

function readEnvInt(name: string, fallback: number, min: number, max: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === "") return fallback;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(min, Math.min(max, Math.floor(parsed)));
}

export interface DelegationGuardConfig {
  readonly maxDepth: number;
  readonly maxActiveSubagents: number;
  readonly maxSubscriptionConcurrency: number;
  readonly maxApiConcurrency: number;
  readonly globalStaggerMs: number;
  readonly subscriptionCooldownMs: number;
  readonly subscriptionDelegationsPer10m: number;
  readonly apiDelegationsPer10m: number;
}

export function resolveDelegationGuardConfig(
  overrides?: Partial<DelegationGuardConfig>,
): DelegationGuardConfig {
  const inVitest = process.env.VITEST === "true";
  return {
    maxDepth: overrides?.maxDepth ?? readEnvInt("OCEAN_MAX_DELEGATION_DEPTH", 2, 0, 5),
    maxActiveSubagents:
      overrides?.maxActiveSubagents ?? readEnvInt("OCEAN_MAX_ACTIVE_SUBAGENTS", 3, 1, 20),
    maxSubscriptionConcurrency:
      overrides?.maxSubscriptionConcurrency ??
      readEnvInt("OCEAN_MAX_SUBSCRIPTION_CONCURRENCY", 2, 1, 10),
    maxApiConcurrency:
      overrides?.maxApiConcurrency ?? readEnvInt("OCEAN_MAX_API_CONCURRENCY", 5, 1, 20),
    globalStaggerMs:
      overrides?.globalStaggerMs ??
      (inVitest ? 0 : readEnvInt("OCEAN_DELEGATION_GLOBAL_STAGGER_MS", 2_500, 0, 60_000)),
    subscriptionCooldownMs:
      overrides?.subscriptionCooldownMs ??
      (inVitest ? 0 : readEnvInt("OCEAN_SUBSCRIPTION_COOLDOWN_MS", 4_500, 0, 120_000)),
    subscriptionDelegationsPer10m:
      overrides?.subscriptionDelegationsPer10m ??
      readEnvInt("OCEAN_SUBSCRIPTION_DELEGATIONS_PER_10M", 8, 1, 100),
    apiDelegationsPer10m:
      overrides?.apiDelegationsPer10m ?? readEnvInt("OCEAN_API_DELEGATIONS_PER_10M", 24, 1, 200),
  };
}

/**
 * Subscription/OAuth seats (Claude Pro/Max/Team, ChatGPT Plus/Pro/Team, Antigravity OAuth,
 * Cursor) are priced for human-paced interactive coding, whereas API-key/OpenCode/Bedrock/Vertex
 * endpoints explicitly allow automated multi-agent fan-out.
 */
export function isSubscriptionProvider(
  provider: Pick<ServerProvider, "driver" | "auth"> | undefined,
): boolean {
  if (provider === undefined) return true;
  if (provider.driver === "opencode") return false;
  if (provider.auth.endpoint !== undefined && provider.auth.endpoint.trim().length > 0) {
    return false;
  }
  const authType = provider.auth.type?.trim().toLowerCase();
  if (authType !== undefined && API_AUTH_TYPES.has(authType)) {
    return false;
  }
  return true;
}

export interface DelegationLineage {
  readonly depth: number;
  readonly rootThreadId: ThreadId;
  readonly ancestorThreadIds: ReadonlyArray<ThreadId>;
  readonly ancestorProviderInstanceIds: ReadonlyArray<ProviderInstanceId>;
}

export interface DelegationThreadReader<E1 = never, E2 = never, E3 = never> {
  readonly getThreadShell: (
    threadId: ThreadId,
  ) => Effect.Effect<OrchestrationV2ThreadShell | null, E1>;
  readonly getThreadRecords: (
    threadId: ThreadId,
    fields: readonly ["subagents"],
    filter?: ProjectionRecordFilter,
  ) => Effect.Effect<{ readonly subagents: ReadonlyArray<OrchestrationV2Subagent> }, E2>;
  readonly listAppOwnedChildThreadIds: (
    threadId: ThreadId,
  ) => Effect.Effect<ReadonlyArray<ThreadId>, E3>;
}

function safeRead<A, E>(thunk: () => Effect.Effect<A, E>, fallback: A): Effect.Effect<A> {
  return Effect.suspend(thunk).pipe(Effect.catchCause(() => Effect.succeed(fallback)));
}

const inspectDelegationLineage = Effect.fn("DelegationGuard.inspectDelegationLineage")(
  function* <E1, E2, E3>(
    reader: DelegationThreadReader<E1, E2, E3>,
    startThreadId: ThreadId,
  ) {
    const ancestorThreadIds: Array<ThreadId> = [];
    const ancestorProviderInstanceIds: Array<ProviderInstanceId> = [];
    const visited = new Set<ThreadId>([startThreadId]);
    let currentThreadId: ThreadId = startThreadId;
    let depth = 0;

    for (let hop = 0; hop < MAX_LINEAGE_HOPS; hop++) {
      const shell = yield* safeRead(() => reader.getThreadShell(currentThreadId), null);
      if (shell === null) break;
      if (hop === 0) {
        ancestorProviderInstanceIds.push(shell.modelSelection.instanceId);
      }
      if (
        shell.lineage.parentThreadId === null ||
        shell.lineage.relationshipToParent !== "subagent"
      ) {
        break;
      }
      const parentId = shell.lineage.parentThreadId;
      if (visited.has(parentId)) break;
      visited.add(parentId);
      depth += 1;
      ancestorThreadIds.push(parentId);
      const parentShell = yield* safeRead(() => reader.getThreadShell(parentId), null);
      if (parentShell !== null) {
        ancestorProviderInstanceIds.push(parentShell.modelSelection.instanceId);
      }
      currentThreadId = parentId;
    }

    return {
      depth,
      rootThreadId: currentThreadId,
      ancestorThreadIds,
      ancestorProviderInstanceIds,
    } satisfies DelegationLineage;
  },
);

const isActiveSubagent = (subagent: OrchestrationV2Subagent): boolean =>
  subagent.origin === "app_owned" &&
  (subagent.status === "running" || subagent.status === "pending");

const collectActiveTreeSubagents = Effect.fn("DelegationGuard.collectActiveTreeSubagents")(
  function* <E1, E2, E3>(
    reader: DelegationThreadReader<E1, E2, E3>,
    rootThreadId: ThreadId,
  ) {
    const visited = new Set<ThreadId>();
    const queue: Array<ThreadId> = [rootThreadId];
    const active: Array<OrchestrationV2Subagent> = [];

    while (queue.length > 0) {
      const threadId = queue.shift()!;
      if (visited.has(threadId)) continue;
      visited.add(threadId);
      const { subagents } = yield* safeRead(
        () =>
          reader.getThreadRecords(threadId, ["subagents"], { omitSettledSubagents: true }),
        { subagents: [] },
      );
      for (const subagent of subagents) {
        if (isActiveSubagent(subagent)) {
          active.push(subagent);
        }
      }
      const childIds = yield* safeRead(() => reader.listAppOwnedChildThreadIds(threadId), []);
      for (const childId of childIds) {
        if (!visited.has(childId)) queue.push(childId);
      }
    }

    return active;
  },
);

export class DelegationGuard {
  private readonly providerSemaphores = new Map<string, Semaphore.Semaphore>();
  private readonly globalSemaphore = Semaphore.makeUnsafe(1);
  private readonly recentTimestampsByProvider = new Map<string, Array<number>>();
  private lastGlobalDispatchAt = 0;

  private semaphoreFor(key: string): Semaphore.Semaphore {
    let sem = this.providerSemaphores.get(key);
    if (sem === undefined) {
      sem = Semaphore.makeUnsafe(1);
      this.providerSemaphores.set(key, sem);
    }
    return sem;
  }

  /** Enforces depth, circular-loop, concurrency, rate-limit, and stagger guardrails on `delegate_task`. */
  readonly checkAndPaceDelegation = Effect.fn("DelegationGuard.checkAndPaceDelegation")(function* <
    E1,
    E2,
    E3,
  >(
    this: DelegationGuard,
    input: {
      readonly reader: DelegationThreadReader<E1, E2, E3>;
      readonly parentThreadId: ThreadId;
      readonly targetProvider: ServerProvider;
      readonly config?: DelegationGuardConfig | undefined;
    },
  ) {
    const config = input.config ?? resolveDelegationGuardConfig();
    const lineage = yield* inspectDelegationLineage(input.reader, input.parentThreadId);
    const nextDepth = lineage.depth + 1;

    if (nextDepth > config.maxDepth) {
      return yield* new OrchestratorMcpFailure({
        code: "capability_denied",
        message: `Delegation depth limit reached (${lineage.depth}/${config.maxDepth}). Complete this subtask directly instead of spawning deeper sub-subagents.`,
      });
    }

    const subscriptionTarget = isSubscriptionProvider(input.targetProvider);
    if (
      lineage.depth >= 1 &&
      subscriptionTarget &&
      lineage.ancestorProviderInstanceIds.includes(input.targetProvider.instanceId)
    ) {
      return yield* new OrchestratorMcpFailure({
        code: "capability_denied",
        message: `Circular subscription delegation blocked: subagent cannot delegate back to ancestor subscription provider "${input.targetProvider.instanceId}". Finish your turn to return your result, or delegate to an API-key / OpenCode instance instead.`,
      });
    }

    const activeInTree = yield* collectActiveTreeSubagents(input.reader, lineage.rootThreadId);
    if (activeInTree.length >= config.maxActiveSubagents) {
      return yield* new OrchestratorMcpFailure({
        code: "rate_limited",
        message: `Active subagent limit reached (${activeInTree.length}/${config.maxActiveSubagents} running in this thread tree). Wait for a running subagent to finish before spawning another.`,
      });
    }

    const providerKey = input.targetProvider.instanceId;
    const activeForProvider = activeInTree.filter(
      (subagent) => subagent.providerInstanceId === providerKey,
    ).length;
    const providerConcurrencyCap = subscriptionTarget
      ? config.maxSubscriptionConcurrency
      : config.maxApiConcurrency;
    if (activeForProvider >= providerConcurrencyCap) {
      return yield* new OrchestratorMcpFailure({
        code: "rate_limited",
        message: `Concurrent subagent limit reached for "${providerKey}" (${activeForProvider}/${providerConcurrencyCap}). Wait for an active "${providerKey}" task to finish or route to another provider.`,
      });
    }

    const providerSem = this.semaphoreFor(providerKey);
    const self = this;
    yield* self.globalSemaphore.withPermits(1)(
      providerSem.withPermits(1)(
        Effect.gen(function* () {
          const now = yield* Clock.currentTimeMillis;
          const windowCap = subscriptionTarget
            ? config.subscriptionDelegationsPer10m
            : config.apiDelegationsPer10m;
          const history = (self.recentTimestampsByProvider.get(providerKey) ?? []).filter(
            (ts) => now - ts < TEN_MINUTES_MS,
          );
          if (history.length >= windowCap) {
            const oldest = history[0]!;
            const waitSeconds = Math.max(1, Math.ceil((TEN_MINUTES_MS - (now - oldest)) / 1_000));
            return yield* new OrchestratorMcpFailure({
              code: "rate_limited",
              message: `Normal-usage rate limit reached for "${providerKey}" (${history.length}/${windowCap} delegations in 10m). Wait ${waitSeconds}s before delegating again, or use an API-key / OpenCode provider.`,
            });
          }

          const providerCooldownMs = subscriptionTarget ? config.subscriptionCooldownMs : 0;
          const lastProviderAt = history.at(-1) ?? 0;
          const providerWaitMs =
            providerCooldownMs > 0 ? Math.max(0, lastProviderAt + providerCooldownMs - now) : 0;
          const globalWaitMs =
            config.globalStaggerMs > 0
              ? Math.max(0, self.lastGlobalDispatchAt + config.globalStaggerMs - now)
              : 0;
          const paceMs = Math.max(providerWaitMs, globalWaitMs);
          if (paceMs > 0) {
            yield* Effect.sleep(Duration.millis(paceMs));
          }
          const dispatchedAt = yield* Clock.currentTimeMillis;
          self.lastGlobalDispatchAt = dispatchedAt;
          history.push(dispatchedAt);
          self.recentTimestampsByProvider.set(providerKey, history);
        }),
      ),
    );

    return lineage;
  });

  /**
   * Blocks a delegated subagent from using `ocean_thread_send` to message an ancestor thread,
   * preventing circular back-and-forth OAuth loops (`Opus -> agy -> Opus`).
   */
  readonly assertNoCircularThreadSend = Effect.fn("DelegationGuard.assertNoCircularThreadSend")(
    function* <E1, E2, E3>(input: {
      readonly reader: DelegationThreadReader<E1, E2, E3>;
      readonly callerThreadId: ThreadId;
      readonly targetThreadId: ThreadId;
    }) {
      const lineage = yield* inspectDelegationLineage(input.reader, input.callerThreadId);
      if (lineage.depth > 0 && lineage.ancestorThreadIds.includes(input.targetThreadId)) {
        return yield* new OrchestratorMcpFailure({
          code: "capability_denied",
          message:
            "Circular subagent messaging is blocked: a delegated subagent cannot send messages back to an ancestor thread. Finish your turn to return your result.",
        });
      }
    },
  );
}
