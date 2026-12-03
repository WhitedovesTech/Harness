import {
  CommandId,
  NodeId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProjectId,
  ThreadId,
  type OrchestrationV2Subagent,
  type OrchestrationV2ThreadShell,
  type ServerProvider,
} from "@ocean/contracts";
import { assert, describe, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

import {
  DelegationGuard,
  isSubscriptionProvider,
  resolveDelegationGuardConfig,
  type DelegationThreadReader,
} from "./DelegationGuard.ts";

function makeProvider(
  overrides: Partial<ServerProvider> & Pick<ServerProvider, "instanceId" | "driver">,
): ServerProvider {
  return {
    enabled: true,
    installed: true,
    version: "1.0.0",
    status: "ready",
    auth: { status: "authenticated", type: "oauth-personal" },
    checkedAt: "2026-12-03T00:00:00.000Z",
    models: [],
    slashCommands: [],
    ...overrides,
  } as ServerProvider;
}

function makeShell(input: {
  readonly id: string;
  readonly instanceId: string;
  readonly parentThreadId?: string | null;
  readonly relationshipToParent?: "subagent" | "fork" | null;
}): OrchestrationV2ThreadShell {
  return {
    id: ThreadId.make(input.id),
    projectId: ProjectId.make("project-1"),
    title: input.id,
    modelSelection: {
      instanceId: ProviderInstanceId.make(input.instanceId),
      model: "default",
    },
    runtimeMode: "auto",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    createdAt: "2026-12-03T00:00:00.000Z",
    updatedAt: "2026-12-03T00:00:00.000Z",
    archivedAt: null,
    deletedAt: null,
    createdBy: input.parentThreadId ? "agent" : "user",
    creationSource: input.parentThreadId ? "mcp" : "ui",
    lineage: {
      parentThreadId: input.parentThreadId ? ThreadId.make(input.parentThreadId) : null,
      relationshipToParent: input.relationshipToParent ?? null,
    },
    latestTurn: null,
    activeRun: null,
    pendingApprovalCount: 0,
    pendingUserInputCount: 0,
    unacknowledgedCompletionCount: 0,
    sessionNotes: null,
  } as unknown as OrchestrationV2ThreadShell;
}

function makeSubagent(input: {
  readonly id: string;
  readonly threadId: string;
  readonly childThreadId: string;
  readonly instanceId: string;
  readonly status?: OrchestrationV2Subagent["status"];
}): OrchestrationV2Subagent {
  return {
    id: NodeId.make(input.id),
    threadId: ThreadId.make(input.threadId),
    runId: CommandId.make("run-1") as unknown as OrchestrationV2Subagent["runId"],
    parentNodeId: NodeId.make("node-1"),
    origin: "app_owned",
    createdBy: "agent",
    driver: ProviderDriverKind.make("antigravity"),
    providerInstanceId: ProviderInstanceId.make(input.instanceId),
    providerThreadId: null,
    childThreadId: ThreadId.make(input.childThreadId),
    nativeTaskRef: null,
    prompt: "subtask",
    title: "subtask",
    model: "gemini-4-neon",
    modelSelection: {
      instanceId: ProviderInstanceId.make(input.instanceId),
      model: "gemini-4-neon",
    },
    status: input.status ?? "running",
    result: null,
    startedAt: DateTime.makeUnsafe("2026-12-03T00:00:00.000Z"),
    completedAt: null,
    updatedAt: DateTime.makeUnsafe("2026-12-03T00:00:00.000Z"),
  };
}

function makeReader(input: {
  readonly shells: Record<string, OrchestrationV2ThreadShell>;
  readonly subagentsByThread?: Record<string, ReadonlyArray<OrchestrationV2Subagent>>;
}): DelegationThreadReader {
  return {
    getThreadShell: (threadId) => Effect.succeed(input.shells[threadId] ?? null),
    getThreadRecords: (threadId) =>
      Effect.succeed({ subagents: input.subagentsByThread?.[threadId] ?? [] }),
    listAppOwnedChildThreadIds: (threadId) =>
      Effect.succeed(
        (input.subagentsByThread?.[threadId] ?? [])
          .map((s) => s.childThreadId)
          .filter((id): id is ThreadId => id !== null),
      ),
  };
}

describe("DelegationGuard", () => {
  it("classifies subscription vs API/OpenCode providers accurately", () => {
    const claudeSub = makeProvider({
      instanceId: ProviderInstanceId.make("claudeAgent"),
      driver: ProviderDriverKind.make("claudeAgent"),
      auth: { status: "authenticated", type: "claude-subscription" },
    });
    const agySub = makeProvider({
      instanceId: ProviderInstanceId.make("antigravity"),
      driver: ProviderDriverKind.make("antigravity"),
      auth: { status: "authenticated", type: "oauth-personal" },
    });
    const agyApiKey = makeProvider({
      instanceId: ProviderInstanceId.make("antigravity-api"),
      driver: ProviderDriverKind.make("antigravity"),
      auth: { status: "authenticated", type: "gemini-api-key" },
    });
    const openCode = makeProvider({
      instanceId: ProviderInstanceId.make("opencode"),
      driver: ProviderDriverKind.make("opencode"),
      auth: { status: "authenticated", type: "local" },
    });
    const customClaude = makeProvider({
      instanceId: ProviderInstanceId.make("claude-router"),
      driver: ProviderDriverKind.make("claudeAgent"),
      auth: { status: "authenticated", endpoint: "https://openrouter.ai/api" },
    });

    assert.isTrue(isSubscriptionProvider(claudeSub));
    assert.isTrue(isSubscriptionProvider(agySub));
    assert.isFalse(isSubscriptionProvider(agyApiKey));
    assert.isFalse(isSubscriptionProvider(openCode));
    assert.isFalse(isSubscriptionProvider(customClaude));
  });

  it.effect("blocks delegation beyond maxDepth (default 2)", () =>
    Effect.gen(function* () {
      const guard = new DelegationGuard();
      const reader = makeReader({
        shells: {
          "t-root": makeShell({ id: "t-root", instanceId: "claudeAgent" }),
          "t-child": makeShell({
            id: "t-child",
            instanceId: "antigravity",
            parentThreadId: "t-root",
            relationshipToParent: "subagent",
          }),
          "t-grandchild": makeShell({
            id: "t-grandchild",
            instanceId: "opencode",
            parentThreadId: "t-child",
            relationshipToParent: "subagent",
          }),
        },
      });
      const target = makeProvider({
        instanceId: ProviderInstanceId.make("opencode"),
        driver: ProviderDriverKind.make("opencode"),
      });

      // Depth 1 -> 2 is allowed
      const lineage = yield* guard.checkAndPaceDelegation({
        reader,
        parentThreadId: ThreadId.make("t-child"),
        targetProvider: target,
        config: resolveDelegationGuardConfig({ globalStaggerMs: 0, subscriptionCooldownMs: 0 }),
      });
      assert.equal(lineage.depth, 1);

      // Depth 2 -> 3 is blocked
      const blocked = yield* guard
        .checkAndPaceDelegation({
          reader,
          parentThreadId: ThreadId.make("t-grandchild"),
          targetProvider: target,
          config: resolveDelegationGuardConfig({ globalStaggerMs: 0, subscriptionCooldownMs: 0 }),
        })
        .pipe(Effect.flip);
      assert.equal(blocked.code, "capability_denied");
      assert.include(blocked.message, "depth limit");
    }),
  );

  it.effect("blocks circular subscription delegation and circular ocean_thread_send", () =>
    Effect.gen(function* () {
      const guard = new DelegationGuard();
      const reader = makeReader({
        shells: {
          "t-root": makeShell({ id: "t-root", instanceId: "claudeAgent" }),
          "t-child": makeShell({
            id: "t-child",
            instanceId: "antigravity",
            parentThreadId: "t-root",
            relationshipToParent: "subagent",
          }),
        },
      });
      const claudeSub = makeProvider({
        instanceId: ProviderInstanceId.make("claudeAgent"),
        driver: ProviderDriverKind.make("claudeAgent"),
        auth: { status: "authenticated", type: "oauth" },
      });

      const bounce = yield* guard
        .checkAndPaceDelegation({
          reader,
          parentThreadId: ThreadId.make("t-child"),
          targetProvider: claudeSub,
          config: resolveDelegationGuardConfig({ globalStaggerMs: 0, subscriptionCooldownMs: 0 }),
        })
        .pipe(Effect.flip);
      assert.equal(bounce.code, "capability_denied");
      assert.include(bounce.message, "Circular subscription delegation");

      const sendBack = yield* guard
        .assertNoCircularThreadSend({
          reader,
          callerThreadId: ThreadId.make("t-child"),
          targetThreadId: ThreadId.make("t-root"),
        })
        .pipe(Effect.flip);
      assert.equal(sendBack.code, "capability_denied");
      assert.include(sendBack.message, "Circular subagent messaging");
    }),
  );

  it.effect("enforces concurrency caps and 10m sliding rate limits", () =>
    Effect.gen(function* () {
      const guard = new DelegationGuard();
      const agySub = makeProvider({
        instanceId: ProviderInstanceId.make("antigravity"),
        driver: ProviderDriverKind.make("antigravity"),
        auth: { status: "authenticated", type: "oauth-personal" },
      });
      const readerBusy = makeReader({
        shells: { "t-root": makeShell({ id: "t-root", instanceId: "claudeAgent" }) },
        subagentsByThread: {
          "t-root": [
            makeSubagent({
              id: "n-1",
              threadId: "t-root",
              childThreadId: "c-1",
              instanceId: "antigravity",
            }),
            makeSubagent({
              id: "n-2",
              threadId: "t-root",
              childThreadId: "c-2",
              instanceId: "antigravity",
            }),
          ],
        },
      });

      const concurrencyBlocked = yield* guard
        .checkAndPaceDelegation({
          reader: readerBusy,
          parentThreadId: ThreadId.make("t-root"),
          targetProvider: agySub,
          config: resolveDelegationGuardConfig({
            maxSubscriptionConcurrency: 2,
            globalStaggerMs: 0,
            subscriptionCooldownMs: 0,
          }),
        })
        .pipe(Effect.flip);
      assert.equal(concurrencyBlocked.code, "rate_limited");
      assert.include(concurrencyBlocked.message, "Concurrent subagent limit");

      // Rate-limit cap check on clean tree
      const readerIdle = makeReader({
        shells: { "t-root": makeShell({ id: "t-root", instanceId: "claudeAgent" }) },
      });
      const cfg = resolveDelegationGuardConfig({
        subscriptionDelegationsPer10m: 2,
        globalStaggerMs: 0,
        subscriptionCooldownMs: 0,
      });
      yield* guard.checkAndPaceDelegation({
        reader: readerIdle,
        parentThreadId: ThreadId.make("t-root"),
        targetProvider: agySub,
        config: cfg,
      });
      yield* guard.checkAndPaceDelegation({
        reader: readerIdle,
        parentThreadId: ThreadId.make("t-root"),
        targetProvider: agySub,
        config: cfg,
      });
      const rateBlocked = yield* guard
        .checkAndPaceDelegation({
          reader: readerIdle,
          parentThreadId: ThreadId.make("t-root"),
          targetProvider: agySub,
          config: cfg,
        })
        .pipe(Effect.flip);
      assert.equal(rateBlocked.code, "rate_limited");
      assert.include(rateBlocked.message, "Normal-usage rate limit");
    }),
  );
});
