// @effect-diagnostics globalDate:off globalTimers:off - Streamed text and tool output are batched by synchronous callbacks from the Promise-based model stream.
import {
  ProviderDriverKind,
  settingsSecretLiteral,
  type ModelSelection,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2ExecutionNode,
  type OrchestrationV2ProviderCapabilities,
  type OrchestrationV2ProviderSession,
  type OrchestrationV2ProviderThread,
  type OrchestrationV2ProviderTurn,
  type OrchestrationV2RuntimeRequest,
  type OrchestrationV2TurnItem,
  type OrchestrationV2TurnItemStatus,
  type ProviderApprovalDecision,
  type ProviderInstanceId,
  type RuntimeRequestId,
  type ThreadId,
} from "@ocean/contracts";
import * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";

import { providerMessageTextWithAttachmentPaths } from "@ocean/provider-core/server/attachmentPrompt";
import { makeProviderFailure } from "@ocean/provider-core/server/failure";
import * as IdAllocator from "@ocean/provider-core/server/IdAllocator";
import * as McpProviderSession from "@ocean/provider-core/server/mcpSession";
import * as McpProviderSessions from "@ocean/provider-core/server/McpProviderSessions";
import * as ProviderAdapter from "@ocean/provider-core/server/ProviderAdapter";
import * as ProviderHost from "@ocean/provider-core/server/ProviderHost";
import * as HostProcess from "@ocean/shared/HostProcess";
import { buildRuntimeInstructions } from "@ocean/provider-core/server/runtimeInstructions";
import { randomUuidV4 } from "@ocean/provider-core/server/randomUuid";
import { turnScopedSelectionTransition } from "@ocean/provider-core/server/selectionTransition";

import { anthropicClient } from "./anthropic.ts";
import {
  AgentTurnError,
  compactHistory,
  runAgentTurn,
  type AgentEvent,
  type AgentTurnOutcome,
  type AgentTurnParams,
  type ApprovalDecision,
  type ApprovalRequest,
} from "./agentLoop.ts";
import { emptyHistory, HistoryStore, repairMessages, type History } from "./history.ts";
import { McpClient } from "./mcpClient.ts";
import { openAiClient } from "./openai.ts";
import {
  resolveApiBaseUrl,
  resolveApiContextWindow,
  resolveApiProtocol,
  type ApiSettings,
} from "../settings.ts";
import { makeBuiltinTools, shellFamily, type ToolDefinition } from "./tools.ts";
import { ioError, redactSecret, type ProtocolClient } from "./types.ts";

export const API_PROVIDER = ProviderDriverKind.make("api");

export const ApiProviderCapabilitiesV2 = {
  runtimePolicy: { enforcement: "native" },
  sessions: {
    supportsMultipleProviderThreadsPerSession: false,
    supportsModelSwitchInSession: true,
    supportsProviderSwitchingViaHandoff: true,
    supportsRuntimeModeSwitchInSession: true,
    pendingRequestsSurviveRestart: false,
  },
  threads: {
    canCreateEmptyThread: true,
    canReadThreadSnapshot: true,
    canRollbackThread: false,
    canForkThread: false,
    canForkFromTurn: false,
    canForkFromSubagentThread: false,
    exposesNativeThreadId: true,
  },
  turns: {
    exposesNativeTurnId: true,
    emitsTurnStarted: true,
    emitsTurnCompleted: true,
    supportsInterrupt: true,
    supportsNativeResume: false,
    supportsActiveSteering: false,
    supportsSteeringByInterruptRestart: false,
    supportsQueuedMessages: false,
    terminalStatusQuality: "strong",
  },
  streaming: {
    streamsAssistantText: true,
    streamsReasoning: true,
    streamsToolOutput: true,
    streamsPlanText: false,
    emitsMessageCompleted: true,
  },
  tools: {
    exposesToolItemIds: true,
    emitsToolStarted: true,
    emitsToolCompleted: true,
    emitsToolOutput: true,
    supportsMcpTools: true,
    supportsDynamicToolCallbacks: false,
  },
  approvals: {
    supportsCommandApproval: true,
    supportsFileReadApproval: false,
    supportsFileChangeApproval: true,
    supportsApplyPatchApproval: false,
    approvalsHaveNativeRequestIds: false,
    approvalCallbacksAreLiveOnly: true,
    approvalsCanOriginateFromSubagents: false,
  },
  planning: {
    emitsPlanUpdated: false,
    emitsTodoList: false,
    emitsProposedPlan: false,
    supportsStructuredQuestions: false,
    planDeltasHaveItemIds: false,
  },
  subagents: {
    supportsSubagents: false,
    exposesSubagentThreadIds: false,
    emitsSubagentLifecycle: false,
    canWaitForSubagents: false,
    canCloseSubagents: false,
    canForkSubagentThread: false,
  },
  context: {
    acceptsSystemContext: false,
    acceptsDeveloperContext: false,
    acceptsSyntheticUserContext: true,
    canGenerateSummaries: false,
    canConsumeHandoffSummaries: true,
    supportsDeltaHandoff: true,
    supportsFullThreadHandoff: true,
    maxRecommendedHandoffChars: null,
  },
  checkpointing: {
    appCanCheckpointFilesystem: true,
    supportsNestedCheckpointScopes: false,
    providerCanRollbackConversation: false,
    providerRollbackReturnsSnapshot: false,
    providerCanReadConversationSnapshot: true,
  },
  identity: {
    nativeThreadIds: "strong",
    nativeTurnIds: "strong",
    nativeItemIds: "strong",
    nativeRequestIds: "weak",
  },
} satisfies OrchestrationV2ProviderCapabilities;

const RUNTIME_INTRO = `You are a coding agent working in the user's project through Ocean. Work on your own: read the relevant code before changing it, make focused edits, run the project's own checks, and finish by saying what you changed and what you could not verify.`;

const RUNTIME_TOOL_GUIDE = `Tools:
- bash runs one command in the workspace and returns its output and exit code. Output is truncated, so narrow commands (grep, head) rather than dumping files.
- read_file reads a text file; use offset and limit for large ones.
- edit_file replaces an exact string that matches once; prefer it for changes to existing files.
- write_file creates a file or replaces one entirely.
- Ocean tools may also be listed. Use them when the task needs them, such as previews or other agents.`;

const RUNTIME_SAFETY = `Use relative paths. Do not paste large file contents back into your replies; keep them short and plain. If the user declines a tool call, do not retry the same action: choose another route or ask. Never ask for or repeat API keys or other secrets.`;

export const RUNTIME_DESCRIPTION = `${RUNTIME_INTRO}

${RUNTIME_TOOL_GUIDE}

${RUNTIME_SAFETY}`;

/** Lean drops the tool guide: every tool's own description and schema still reaches the model. */
const LEAN_RUNTIME_DESCRIPTION = `${RUNTIME_INTRO}

${RUNTIME_SAFETY}`;

export interface ApiAdapterOptions {
  readonly instanceId: ProviderInstanceId;
  readonly settings: ApiSettings;
  readonly environment: NodeJS.ProcessEnv;
  /** Where conversations are saved so a restart can resume them. */
  readonly historyDirectory: string;
  readonly platform?: NodeJS.Platform;
  readonly fetch?: typeof globalThis.fetch;
  readonly client?: ProtocolClient;
  /** Coalescing window for streamed text; 0 flushes on every delta. */
  readonly flushIntervalMs?: number;
}

const FLUSH_MS = 60;
const TOOL_OUTPUT_ITEM_LIMIT = 30_000;
const DYNAMIC_OUTPUT_LIMIT = 8_000;
const FILE_CHANGE_TEXT_LIMIT = 50_000;
const APPROVAL_OPTIONS = [
  { decision: "accept", label: "Allow" },
  { decision: "acceptForSession", label: "Allow for this session" },
  { decision: "decline", label: "Deny" },
] as const;

const nativeRef = (nativeId: string) => ({
  driver: API_PROVIDER,
  nativeId,
  strength: "strong" as const,
});
const nowUtc = () => DateTime.makeUnsafe(new Date());
const clip = (text: string, limit: number) =>
  text.length > limit
    ? `${text.slice(0, limit)}\n… [${text.length - limit} characters omitted]`
    : text;

interface TextState {
  readonly kind: "text" | "reasoning";
  text: string;
  readonly ordinal: number;
  readonly startedAt: DateTime.Utc;
  timer: ReturnType<typeof setTimeout> | undefined;
  done: boolean;
}

interface ToolState {
  readonly name: string;
  readonly kind: Extract<AgentEvent, { type: "tool_start" }>["kind"];
  readonly args: Record<string, unknown>;
  readonly ordinal: number;
  readonly startedAt: DateTime.Utc;
  output: string;
  chunk: string;
  timer: ReturnType<typeof setTimeout> | undefined;
  done: boolean;
}

interface ActiveTurn {
  readonly input: ProviderAdapter.ProviderAdapterV2TurnInput;
  providerTurn: OrchestrationV2ProviderTurn;
  readonly nativeId: string;
  readonly texts: Map<string, TextState>;
  readonly tools: Map<string, ToolState>;
  readonly ordinals: Map<string, number>;
  nextOrdinal: number;
  readonly done: Deferred.Deferred<void>;
  fiber: Fiber.Fiber<void> | undefined;
  contextTokens: number | undefined;
  contextWindow: number;
}

interface PendingApproval {
  readonly deferred: Deferred.Deferred<ApprovalDecision>;
  request: OrchestrationV2RuntimeRequest;
  node: OrchestrationV2ExecutionNode;
  item: Extract<OrchestrationV2TurnItem, { type: "approval_request" }>;
  readonly kind: ApprovalRequest["kind"];
  response?: ProviderApprovalDecision;
}

export const buildSystemPrompt = (input: {
  readonly cwd: string;
  readonly platform: NodeJS.Platform;
  readonly model: string;
  readonly runtimePolicy: ProviderAdapter.ProviderAdapterV2RuntimePolicy;
  readonly agentFeedback: ProviderAdapter.ProviderAdapterV2TurnInput["agentFeedback"];
  readonly hasMcp: boolean;
}): string => {
  const shell = shellFamily(input.platform);
  const lean = input.runtimePolicy.contextLevel === "lean";
  return [
    lean ? LEAN_RUNTIME_DESCRIPTION : RUNTIME_DESCRIPTION,
    `Working directory: ${input.cwd}\nPlatform: ${input.platform} (${shell === "powershell" ? "commands run in PowerShell" : "commands run in bash"})\nToday: ${new Date().toISOString().slice(0, 10)}`,
    buildRuntimeInstructions({
      harness: "API",
      model: input.model,
      agentFeedback: input.hasMcp ? (input.agentFeedback ?? "off") : "off",
      runtimePolicy: input.runtimePolicy,
      contextLevel: input.runtimePolicy.contextLevel,
    }),
  ].join("\n\n");
};

export const makeApiAdapterV2 = Effect.fn("makeApiAdapterV2")(function* (
  options: ApiAdapterOptions,
) {
  const idAllocator = yield* IdAllocator.IdAllocatorV2;
  const providerHost = yield* ProviderHost.ProviderHost;
  const mcpSessions = yield* McpProviderSessions.McpProviderSessions;

  const apiKey = settingsSecretLiteral(options.settings.apiKey);
  const platform = options.platform ?? (yield* HostProcess.Platform);
  const client: ProtocolClient =
    options.client ??
    (resolveApiProtocol(options.settings) === "anthropic" ? anthropicClient : openAiClient);
  const endpoint = {
    baseUrl: resolveApiBaseUrl(options.settings),
    apiKey,
    ...(options.fetch ? { fetch: options.fetch } : {}),
  };
  const store = new HistoryStore(options.historyDirectory);
  const flushMs = options.flushIntervalMs ?? FLUSH_MS;

  const protocolError = (detail: string, cause?: unknown) =>
    new ProviderAdapter.ProviderAdapterProtocolError({
      driver: API_PROVIDER,
      detail: redactSecret(detail, apiKey),
      ...(cause === undefined ? {} : { cause }),
    });

  return ProviderAdapter.ProviderAdapterV2.of({
    instanceId: options.instanceId,
    driver: API_PROVIDER,
    getCapabilities: Effect.fn("ApiAdapterV2.getCapabilities")(function () {
      return Effect.succeed(ApiProviderCapabilitiesV2);
    }),
    planSelectionTransition: Effect.fn("ApiAdapterV2.planSelectionTransition")(function () {
      return Effect.succeed(turnScopedSelectionTransition());
    }),
    openSession: Effect.fn("ApiAdapterV2.openSession")(function* (
      input: ProviderAdapter.ProviderAdapterV2OpenSessionInput,
    ) {
      if (!options.settings.enabled) return yield* protocolError("This API provider is disabled");
      const scope = yield* Effect.scope;
      const cwd = input.runtimePolicy.cwd ?? providerHost.paths.cwd;
      const createdAt = nowUtc();
      let session: OrchestrationV2ProviderSession = {
        id: input.providerSessionId,
        driver: API_PROVIDER,
        providerInstanceId: options.instanceId,
        status: "ready",
        cwd,
        model: input.modelSelection.model,
        capabilities: ApiProviderCapabilitiesV2,
        createdAt,
        updatedAt: createdAt,
        lastError: null,
      };
      const events = yield* Queue.unbounded<
        ProviderAdapter.ProviderAdapterV2Event,
        ProviderAdapter.ProviderAdapterV2Error | Cause.Done
      >();
      const emit = (event: ProviderAdapter.ProviderAdapterV2Event) => {
        Queue.offerUnsafe(events, event);
      };

      let thread: OrchestrationV2ProviderThread | undefined;
      let history: History | undefined;
      let active: ActiveTurn | undefined;
      let closed = false;
      const pending = new Map<RuntimeRequestId, PendingApproval>();
      const sessionApprovals = new Set<ApprovalRequest["kind"]>();
      const seenContext = new Map<string, string>();
      let mcp:
        | { readonly client: McpClient; tools: ReadonlyArray<ToolDefinition>; stale: boolean }
        | undefined;
      let mcpChecked = false;
      let mcpEnvironment = options.environment;
      const builtinTools = makeBuiltinTools(platform);

      const setSession = (status: OrchestrationV2ProviderSession["status"], lastError?: string) => {
        session = {
          ...session,
          status,
          lastError:
            lastError === undefined
              ? null
              : makeProviderFailure({ message: redactSecret(lastError, apiKey) }).message,
          updatedAt: nowUtc(),
        };
        emit({ type: "provider_session.updated", driver: API_PROVIDER, providerSession: session });
      };
      const updateThread = (patch: Partial<OrchestrationV2ProviderThread>) => {
        if (!thread) return;
        thread = { ...thread, ...patch, updatedAt: nowUtc() };
        emit({ type: "provider_thread.updated", driver: API_PROVIDER, providerThread: thread });
      };

      yield* Effect.addFinalizer(() =>
        Effect.gen(function* () {
          closed = true;
          if (active) yield* finish(active, "cancelled", "The session was closed.");
          yield* Queue.shutdown(events);
        }),
      );

      const nativeThreadId = () => thread?.nativeThreadRef?.nativeId ?? input.threadId;
      const persist = Effect.tryPromise({
        try: () => (history ? store.save(nativeThreadId(), history) : Promise.resolve()),
        catch: ioError,
      }).pipe(Effect.ignore);

      const loadHistory = Effect.fnUntraced(function* () {
        if (history) return history;
        history = yield* Effect.tryPromise({
          try: () => store.load(nativeThreadId()),
          catch: ioError,
        }).pipe(Effect.orElseSucceed(emptyHistory));
        return history;
      });

      const ordinalFor = (turn: ActiveTurn, key: string) => {
        let ordinal = turn.ordinals.get(key);
        if (ordinal === undefined) {
          ordinal = turn.nextOrdinal++;
          turn.ordinals.set(key, ordinal);
        }
        return ordinal;
      };
      const identity = (turn: ActiveTurn, key: string) =>
        `${options.instanceId}:${turn.input.providerThread.id}:${turn.nativeId}:${key}`;
      const baseItem = (turn: ActiveTurn, key: string, startedAt: DateTime.Utc) => ({
        id: idAllocator.derive.turnItemFromProviderItem({
          driver: API_PROVIDER,
          nativeItemId: identity(turn, key),
        }),
        nodeId: idAllocator.derive.nodeFromProviderItem({
          driver: API_PROVIDER,
          nativeItemId: identity(turn, key),
        }),
        threadId: turn.input.threadId,
        runId: turn.input.runId,
        providerThreadId: turn.input.providerThread.id,
        providerTurnId: turn.providerTurn.id,
        nativeItemRef: nativeRef(key),
        parentItemId: null,
        ordinal: ordinalFor(turn, key),
        startedAt,
        updatedAt: nowUtc(),
      });
      const emitNode = (
        turn: ActiveTurn,
        base: ReturnType<typeof baseItem>,
        kind: OrchestrationV2ExecutionNode["kind"],
        status: OrchestrationV2TurnItemStatus,
        completedAt: DateTime.Utc | null,
      ) =>
        emit({
          type: "node.updated",
          driver: API_PROVIDER,
          node: {
            id: base.nodeId,
            threadId: base.threadId,
            runId: base.runId,
            parentNodeId: turn.input.rootNodeId,
            rootNodeId: turn.input.rootNodeId,
            kind,
            status,
            countsForRun: false,
            providerThreadId: base.providerThreadId,
            providerTurnId: base.providerTurnId,
            nativeItemRef: base.nativeItemRef,
            runtimeRequestId: null,
            checkpointScopeId: null,
            startedAt: base.startedAt,
            completedAt,
          },
        });

      const publishText = (
        turn: ActiveTurn,
        key: string,
        state: TextState,
        settledAs: OrchestrationV2TurnItemStatus = "completed",
      ) => {
        const status: OrchestrationV2TurnItemStatus = state.done ? settledAs : "running";
        const completedAt = state.done ? nowUtc() : null;
        const base = baseItem(turn, key, state.startedAt);
        const streaming = !state.done;
        if (state.kind === "text") {
          const messageId = idAllocator.derive.messageFromProviderItem({
            driver: API_PROVIDER,
            nativeItemId: identity(turn, key),
          });
          const message: OrchestrationV2ConversationMessage = {
            id: messageId,
            threadId: turn.input.threadId,
            runId: turn.input.runId,
            nodeId: base.nodeId,
            role: "assistant",
            text: state.text,
            attachments: [],
            streaming,
            createdBy: "agent",
            creationSource: "provider",
            createdAt: state.startedAt,
            updatedAt: base.updatedAt,
          };
          emit({ type: "message.updated", driver: API_PROVIDER, message });
          emitNode(turn, base, "assistant_message", status, completedAt);
          emit({
            type: "turn_item.updated",
            driver: API_PROVIDER,
            turnItem: {
              ...base,
              type: "assistant_message",
              status,
              title: null,
              completedAt,
              messageId,
              text: state.text,
              streaming,
            },
          });
        } else {
          emitNode(turn, base, "reasoning", status, completedAt);
          emit({
            type: "turn_item.updated",
            driver: API_PROVIDER,
            turnItem: {
              ...base,
              type: "reasoning",
              status,
              title: null,
              completedAt,
              text: state.text,
              streaming,
            },
          });
        }
      };

      const textDelta = (turn: ActiveTurn, kind: TextState["kind"], key: string, delta: string) => {
        let state = turn.texts.get(key);
        if (!state) {
          state = {
            kind,
            text: "",
            ordinal: ordinalFor(turn, key),
            startedAt: nowUtc(),
            timer: undefined,
            done: false,
          };
          turn.texts.set(key, state);
        }
        state.text += delta;
        if (state.timer !== undefined) return;
        const target = state;
        const flush = () => {
          target.timer = undefined;
          if (!target.done) publishText(turn, key, target);
        };
        if (flushMs === 0) flush();
        else {
          state.timer = setTimeout(flush, flushMs);
          state.timer.unref?.();
        }
      };
      const textDone = (turn: ActiveTurn, key: string, text: string) => {
        const state = turn.texts.get(key);
        if (!state) return;
        if (state.timer !== undefined) clearTimeout(state.timer);
        state.timer = undefined;
        state.text = text;
        state.done = true;
        publishText(turn, key, state);
      };

      const toolItem = (
        turn: ActiveTurn,
        callId: string,
        state: ToolState,
        status: OrchestrationV2TurnItemStatus,
        exitCode?: number,
      ): OrchestrationV2TurnItem => {
        const settled = status !== "running" && status !== "pending";
        const base = {
          ...baseItem(turn, `tool:${callId}`, state.startedAt),
          status,
          title: state.name,
          completedAt: settled ? nowUtc() : null,
        };
        if (state.name === "bash") {
          return {
            ...base,
            type: "command_execution",
            input: String(state.args.command ?? ""),
            output: clip(state.output, TOOL_OUTPUT_ITEM_LIMIT),
            ...(exitCode === undefined ? {} : { exitCode }),
          };
        }
        if (state.kind === "file-change" && typeof state.args.path === "string") {
          const oldStr = state.args.old_string;
          const newStr = state.args.new_string ?? state.args.content;
          return {
            ...base,
            type: "file_change",
            fileName: state.args.path,
            ...(typeof oldStr === "string" ? { oldStr: clip(oldStr, FILE_CHANGE_TEXT_LIMIT) } : {}),
            ...(typeof newStr === "string" ? { newStr: clip(newStr, FILE_CHANGE_TEXT_LIMIT) } : {}),
          };
        }
        return {
          ...base,
          type: "dynamic_tool",
          toolName: state.name,
          input: state.args,
          output: clip(state.output, DYNAMIC_OUTPUT_LIMIT),
        };
      };
      const publishTool = (
        turn: ActiveTurn,
        callId: string,
        state: ToolState,
        status: OrchestrationV2TurnItemStatus,
        exitCode?: number,
      ) => {
        const item = toolItem(turn, callId, state, status, exitCode);
        emitNode(
          turn,
          baseItem(turn, `tool:${callId}`, state.startedAt),
          "tool_call",
          status,
          item.completedAt,
        );
        emit({ type: "turn_item.updated", driver: API_PROVIDER, turnItem: item });
      };

      const handleAgentEvent = (turn: ActiveTurn, event: AgentEvent) => {
        switch (event.type) {
          case "text_delta":
            return textDelta(turn, "text", event.itemId, event.delta);
          case "reasoning_delta":
            return textDelta(turn, "reasoning", event.itemId, event.delta);
          case "text_done":
          case "reasoning_done": {
            if (!turn.texts.has(event.itemId))
              textDelta(turn, event.type === "text_done" ? "text" : "reasoning", event.itemId, "");
            return textDone(turn, event.itemId, event.text);
          }
          case "tool_start": {
            const state: ToolState = {
              name: event.name,
              kind: event.kind,
              args: event.args,
              ordinal: ordinalFor(turn, `tool:${event.callId}`),
              startedAt: nowUtc(),
              output: "",
              chunk: "",
              timer: undefined,
              done: false,
            };
            turn.tools.set(event.callId, state);
            return publishTool(turn, event.callId, state, "running");
          }
          case "tool_output": {
            const state = turn.tools.get(event.callId);
            if (!state) return;
            state.output = (state.output + event.chunk).slice(-TOOL_OUTPUT_ITEM_LIMIT * 2);
            state.chunk += event.chunk;
            if (state.timer !== undefined) return;
            const flush = () => {
              state.timer = undefined;
              const chunk = state.chunk;
              state.chunk = "";
              if (chunk && !state.done)
                emit({
                  type: "command_output.delta",
                  driver: API_PROVIDER,
                  threadId: turn.input.threadId,
                  itemId: baseItem(turn, `tool:${event.callId}`, state.startedAt).id,
                  chunk,
                });
            };
            if (flushMs === 0) flush();
            else {
              state.timer = setTimeout(flush, flushMs);
              state.timer.unref?.();
            }
            return;
          }
          case "tool_end": {
            const state = turn.tools.get(event.callId);
            if (!state) return;
            if (state.timer !== undefined) clearTimeout(state.timer);
            state.timer = undefined;
            state.done = true;
            state.output = event.content;
            return publishTool(
              turn,
              event.callId,
              state,
              event.status === "cancelled" ? "cancelled" : event.status,
              event.exitCode,
            );
          }
          case "usage": {
            turn.contextTokens = event.contextTokens;
            turn.contextWindow = event.contextWindow;
            return updateThread({
              contextUsage: {
                usedTokens: Math.round(event.contextTokens),
                maxTokens: event.contextWindow,
                ...(event.inputTokens === undefined ? {} : { lastInputTokens: event.inputTokens }),
                ...(event.outputTokens === undefined
                  ? {}
                  : { lastOutputTokens: event.outputTokens }),
                compactsAutomatically: true,
                autoCompactThreshold: Math.round(event.contextWindow * 0.8),
              },
            });
          }
          case "compaction": {
            const base = baseItem(turn, `compaction:${turn.nextOrdinal}`, nowUtc());
            emitNode(turn, base, "system", "completed", nowUtc());
            emit({
              type: "turn_item.updated",
              driver: API_PROVIDER,
              turnItem: {
                ...base,
                type: "compaction",
                status: "completed",
                title: null,
                completedAt: nowUtc(),
                driver: API_PROVIDER,
                summary: event.summary,
                beforeTokenCount: Math.round(event.beforeTokens),
                afterTokenCount: Math.round(event.afterTokens),
              },
            });
            return;
          }
        }
      };

      const resolveApproval = (entry: PendingApproval, status: "resolved" | "cancelled") => {
        const time = nowUtc();
        pending.delete(entry.request.id);
        entry.request = {
          ...entry.request,
          status,
          resolvedAt: time,
          ...(entry.response === undefined ? {} : { decision: entry.response }),
          responseCapability: { type: "not_resumable", reason: "This request has ended." },
        };
        const itemStatus = status === "resolved" ? "completed" : "cancelled";
        entry.node = { ...entry.node, status: itemStatus, completedAt: time };
        entry.item = { ...entry.item, status: itemStatus, completedAt: time, updatedAt: time };
        emit({
          type: "runtime_request.updated",
          driver: API_PROVIDER,
          threadId: entry.node.threadId,
          runtimeRequest: entry.request,
        });
        emit({ type: "node.updated", driver: API_PROVIDER, node: entry.node });
        emit({ type: "turn_item.updated", driver: API_PROVIDER, turnItem: entry.item });
      };

      const approve = (turn: ActiveTurn) => (request: ApprovalRequest) =>
        Effect.gen(function* () {
          if (sessionApprovals.has(request.kind)) return "accept" as ApprovalDecision;
          const requestId = yield* idAllocator.allocate
            .runtimeRequest({
              driver: API_PROVIDER,
              providerTurnId: turn.providerTurn.id,
              nativeRequestId: request.callId,
            })
            .pipe(Effect.orDie);
          const time = nowUtc();
          const nodeId = idAllocator.derive.approvalNode({ requestId });
          const runtimeRequest: OrchestrationV2RuntimeRequest = {
            id: requestId,
            nodeId,
            providerTurnId: turn.providerTurn.id,
            nativeRequestRef: nativeRef(request.callId),
            kind: request.kind,
            status: "pending",
            responseCapability: { type: "live", providerSessionId: input.providerSessionId },
            createdAt: time,
            resolvedAt: null,
          };
          const node: OrchestrationV2ExecutionNode = {
            id: nodeId,
            threadId: turn.input.threadId,
            runId: turn.input.runId,
            parentNodeId: turn.input.rootNodeId,
            rootNodeId: turn.input.rootNodeId,
            kind: "approval_request",
            status: "waiting",
            countsForRun: false,
            providerThreadId: turn.input.providerThread.id,
            providerTurnId: turn.providerTurn.id,
            nativeItemRef: nativeRef(request.callId),
            runtimeRequestId: requestId,
            checkpointScopeId: null,
            startedAt: time,
            completedAt: null,
          };
          const item = {
            ...baseItem(turn, `request:${request.callId}`, time),
            id: idAllocator.derive.approvalTurnItem({ requestId }),
            nodeId,
            status: "waiting" as const,
            title: null,
            completedAt: null,
            type: "approval_request" as const,
            requestId,
            requestKind: request.kind,
            prompt: request.prompt,
            options: [...APPROVAL_OPTIONS],
          };
          const deferred = yield* Deferred.make<ApprovalDecision>();
          const entry: PendingApproval = {
            deferred,
            request: runtimeRequest,
            node,
            item,
            kind: request.kind,
          };
          pending.set(requestId, entry);
          emit({
            type: "runtime_request.updated",
            driver: API_PROVIDER,
            threadId: turn.input.threadId,
            runtimeRequest,
          });
          emit({ type: "node.updated", driver: API_PROVIDER, node });
          emit({ type: "turn_item.updated", driver: API_PROVIDER, turnItem: item });
          setSession("waiting");
          const decision = yield* Deferred.await(deferred).pipe(
            Effect.onInterrupt(() => Effect.sync(() => resolveApproval(entry, "cancelled"))),
          );
          if (decision === "acceptForSession") sessionApprovals.add(request.kind);
          if (pending.has(requestId)) resolveApproval(entry, "resolved");
          if (active === turn) setSession("running");
          return decision;
        });

      const finish = Effect.fnUntraced(function* (
        turn: ActiveTurn,
        status: "completed" | "interrupted" | "cancelled" | "failed",
        detail?: string,
        failureError?: AgentTurnError,
      ) {
        if (active !== turn) return;
        active = undefined;
        const completedAt = nowUtc();
        const settledStatus: OrchestrationV2TurnItemStatus =
          status === "completed" ? "completed" : status === "failed" ? "failed" : "interrupted";
        for (const [key, state] of turn.texts) {
          if (state.timer !== undefined) clearTimeout(state.timer);
          state.timer = undefined;
          if (!state.done) {
            state.done = true;
            publishText(turn, key, state, settledStatus);
          }
        }
        for (const [callId, state] of turn.tools) {
          if (state.timer !== undefined) clearTimeout(state.timer);
          state.timer = undefined;
          if (!state.done) {
            state.done = true;
            publishTool(turn, callId, state, settledStatus);
          }
        }
        for (const entry of pending.values()) resolveApproval(entry, "cancelled");
        if (history) history.messages = repairMessages(history.messages);
        yield* persist;
        turn.providerTurn = { ...turn.providerTurn, status, completedAt };
        emit({
          type: "provider_turn.updated",
          driver: API_PROVIDER,
          threadId: turn.input.threadId,
          providerTurn: turn.providerTurn,
        });
        updateThread({
          status: status === "failed" ? "error" : "idle",
          ...(status === "completed"
            ? { nativeConversationHeadRef: nativeRef(turn.nativeId) }
            : {}),
        });
        setSession(
          status === "failed" ? "error" : "ready",
          status === "failed" ? detail : undefined,
        );
        if (status === "failed") {
          const message = redactSecret(detail ?? "The request failed.", apiKey);
          const http = failureError?.status;
          const failure = makeProviderFailure({
            message,
            class:
              http === 429
                ? "usage_limit"
                : http === 401 || http === 403
                  ? "permission_error"
                  : http !== undefined
                    ? "provider_error"
                    : "transport_error",
            retryable: http === undefined || http === 429 || http >= 500,
          });
          const base = baseItem(turn, `failure:${turn.nativeId}`, completedAt);
          emit({
            type: "turn_item.updated",
            driver: API_PROVIDER,
            turnItem: {
              ...base,
              type: "error",
              status: "failed",
              title: null,
              completedAt,
              failure,
            },
          });
          emit({
            type: "turn.terminal",
            driver: API_PROVIDER,
            providerThreadId: turn.providerTurn.providerThreadId,
            providerTurnId: turn.providerTurn.id,
            runOrdinal: turn.input.runOrdinal,
            status: "failed",
            failure,
            failureItemOrdinal: base.ordinal,
            threadDisposition: "reusable",
          });
        } else {
          emit({
            type: "turn.terminal",
            driver: API_PROVIDER,
            providerThreadId: turn.providerTurn.providerThreadId,
            providerTurnId: turn.providerTurn.id,
            runOrdinal: turn.input.runOrdinal,
            status: status === "completed" ? "completed" : status,
            failure: null,
            threadDisposition: "reusable",
          });
        }
        yield* Deferred.succeed(turn.done, undefined);
      });

      const ensureMcp = Effect.fnUntraced(function* (threadId: ThreadId) {
        if (mcpChecked) return;
        mcpChecked = true;
        const config = yield* mcpSessions.read(threadId);
        if (!config) return;
        mcpEnvironment = McpProviderSession.withAgentDeviceEnvironment(options.environment, config);
        mcp = {
          client: new McpClient({
            endpoint: config.endpoint,
            authorizationHeader: config.authorizationHeader,
            deferTools: true,
            ...(options.fetch ? { fetch: options.fetch } : {}),
          }),
          tools: [],
          stale: true,
        };
      });

      const currentTools = Effect.fnUntraced(function* () {
        const server = mcp;
        if (server?.stale) {
          server.stale = false;
          // Ocean tools are optional: an unreachable server must not stop the turn.
          server.tools = yield* Effect.tryPromise({
            try: () => server.client.listTools(AbortSignal.timeout(10_000)),
            catch: ioError,
          }).pipe(Effect.orElseSucceed(() => server.tools));
        }
        const names = new Set(builtinTools.map((tool) => tool.spec.name));
        return [
          ...builtinTools,
          ...(server?.tools.filter((tool) => !names.has(tool.spec.name)) ?? []),
        ];
      });

      const begin = Effect.fnUntraced(function* (
        turnInput: ProviderAdapter.ProviderAdapterV2TurnInput,
        body: (
          turn: ActiveTurn,
          loaded: History,
        ) => Effect.Effect<AgentTurnOutcome | void, AgentTurnError>,
      ) {
        if (closed || !thread) return yield* protocolError("The API session is not attached");
        if (active)
          return yield* new ProviderAdapter.ProviderAdapterProtocolError({
            driver: API_PROVIDER,
            detail: "The API provider already has an active turn",
            reason: "previous_turn_active",
          });
        if (turnInput.modelSelection.instanceId !== options.instanceId)
          return yield* protocolError("Model selection belongs to another provider instance");
        const loaded = yield* loadHistory();
        const nativeId = yield* randomUuidV4;
        const startedAt = nowUtc();
        const providerTurn: OrchestrationV2ProviderTurn = {
          id: idAllocator.derive.providerTurn({
            driver: API_PROVIDER,
            nativeTurnId: `${options.instanceId}:${nativeThreadId()}:${nativeId}`,
          }),
          providerThreadId: turnInput.providerThread.id,
          nodeId: turnInput.rootNodeId,
          runAttemptId: turnInput.attemptId,
          nativeTurnRef: nativeRef(nativeId),
          ordinal: turnInput.providerTurnOrdinal,
          status: "running",
          startedAt,
          completedAt: null,
          model: turnInput.modelSelection.model,
        };
        const turn: ActiveTurn = {
          input: turnInput,
          providerTurn,
          nativeId,
          texts: new Map(),
          tools: new Map(),
          ordinals: new Map(),
          nextOrdinal: turnInput.providerTurnOrdinal * 100 + 1,
          done: yield* Deferred.make<void>(),
          fiber: undefined,
          contextTokens: undefined,
          contextWindow: resolveApiContextWindow(options.settings, turnInput.modelSelection.model),
        };
        active = turn;
        thread = turnInput.providerThread;
        emit({
          type: "provider_turn.updated",
          driver: API_PROVIDER,
          threadId: turnInput.threadId,
          providerTurn,
        });
        updateThread({
          status: "active",
          firstRunOrdinal: thread.firstRunOrdinal ?? turnInput.runOrdinal,
          lastRunOrdinal: turnInput.runOrdinal,
        });
        setSession("running");
        turn.fiber = yield* body(turn, loaded).pipe(
          Effect.matchEffect({
            onSuccess: (outcome) =>
              finish(turn, outcome === "cancelled" ? "interrupted" : "completed"),
            onFailure: (error) => finish(turn, "failed", error.message, error),
          }),
          Effect.catchCause((cause) =>
            Cause.hasInterruptsOnly(cause)
              ? Effect.void
              : finish(turn, "failed", "The API provider hit an unexpected error."),
          ),
          Effect.forkIn(scope),
        );
      });

      const params = (
        turn: ActiveTurn,
        loaded: History,
        tools: Effect.Effect<ReadonlyArray<ToolDefinition>>,
      ): AgentTurnParams => {
        const turnInput = turn.input;
        const model = turnInput.modelSelection.model;
        const modelEntry = options.settings.models.find((entry) => entry.slug === model);
        return {
          client,
          endpoint,
          model,
          contextWindow: turn.contextWindow,
          maxOutputTokens: modelEntry?.maxOutputTokens,
          system: buildSystemPrompt({
            cwd,
            platform,
            model,
            runtimePolicy: turnInput.runtimePolicy,
            agentFeedback: turnInput.agentFeedback,
            hasMcp: mcp !== undefined,
          }),
          history: loaded,
          getTools: tools,
          runtimeMode: turnInput.runtimePolicy.runtimeMode,
          cwd,
          roots: [cwd, ...(turnInput.runtimePolicy.workspace?.extraRoots ?? [])],
          env: mcpEnvironment,
          platform,
          emit: (event) => handleAgentEvent(turn, event),
          approve: approve(turn),
          persist,
          afterTool: (name) =>
            Effect.sync(() => {
              if (mcp && name === "tool_search") mcp.stale = true;
            }),
        };
      };

      const userText = Effect.fnUntraced(function* (
        turnInput: ProviderAdapter.ProviderAdapterV2TurnInput,
      ) {
        let text = yield* providerMessageTextWithAttachmentPaths({
          text: turnInput.message.text,
          attachments: turnInput.message.attachments,
          resolveAttachmentPath: providerHost.resolveAttachmentPath,
          resolveExtractedTextPath: providerHost.resolveExtractedTextPath,
        });
        const notes = (turnInput.appContext ?? []).filter(
          (entry) => seenContext.get(entry.key) !== entry.text,
        );
        for (const entry of notes) seenContext.set(entry.key, entry.text);
        if (notes.length > 0)
          text += `\n\n${notes.map((entry) => `<app_context key="${entry.key}">\n${entry.text}\n</app_context>`).join("\n")}`;
        return text;
      });

      const attach = Effect.fnUntraced(function* (
        args: ProviderAdapter.ProviderAdapterV2EnsureThreadInput,
      ) {
        if (closed) return yield* protocolError("The API session is closed");
        const existing = args.existingProviderThread;
        if (
          existing &&
          (existing.driver !== API_PROVIDER || existing.providerInstanceId !== options.instanceId)
        )
          return yield* protocolError("This thread belongs to another provider instance");
        if (thread && thread.appThreadId === args.threadId) return thread;
        const nativeId =
          existing?.nativeThreadRef?.nativeId ??
          input.initialNativeThreadId ??
          (yield* randomUuidV4);
        const time = nowUtc();
        thread = existing
          ? {
              ...existing,
              providerSessionId: input.providerSessionId,
              nativeThreadRef: nativeRef(nativeId),
              status: "idle",
              updatedAt: time,
            }
          : {
              id: idAllocator.derive.providerThread({
                driver: API_PROVIDER,
                providerInstanceId: options.instanceId,
                nativeThreadId: nativeId,
              }),
              driver: API_PROVIDER,
              providerInstanceId: options.instanceId,
              providerSessionId: input.providerSessionId,
              appThreadId: args.threadId,
              ownerNodeId: null,
              nativeThreadRef: nativeRef(nativeId),
              nativeConversationHeadRef: null,
              status: "idle",
              firstRunOrdinal: null,
              lastRunOrdinal: null,
              handoffIds: [],
              forkedFrom: null,
              createdAt: time,
              updatedAt: time,
            };
        history = undefined;
        emit({ type: "provider_thread.updated", driver: API_PROVIDER, providerThread: thread });
        return thread;
      });

      const validateThread = (candidate: OrchestrationV2ProviderThread) =>
        thread !== undefined &&
        candidate.driver === API_PROVIDER &&
        candidate.providerInstanceId === options.instanceId &&
        candidate.appThreadId === thread.appThreadId;

      const runtime: ProviderAdapter.ProviderAdapterV2SessionRuntime = {
        instanceId: options.instanceId,
        driver: API_PROVIDER,
        providerSessionId: input.providerSessionId,
        providerSession: session,
        events: Stream.fromQueue(events),
        getModelContextWindow: (selection: ModelSelection) =>
          resolveApiContextWindow(options.settings, selection.model),
        ensureThread: (args) =>
          attach(args).pipe(
            Effect.mapError(
              (cause) =>
                new ProviderAdapter.ProviderAdapterEnsureThreadError({
                  driver: API_PROVIDER,
                  threadId: args.threadId,
                  cause,
                }),
            ),
          ),
        resumeThread: (args) =>
          attach({
            threadId: args.threadId ?? args.providerThread.appThreadId ?? input.threadId,
            modelSelection: args.modelSelection ?? input.modelSelection,
            runtimePolicy: args.runtimePolicy ?? input.runtimePolicy,
            existingProviderThread: args.providerThread,
          }).pipe(
            Effect.mapError(
              (cause) =>
                new ProviderAdapter.ProviderAdapterResumeThreadError({
                  driver: API_PROVIDER,
                  providerSessionId: input.providerSessionId,
                  providerThreadId: args.providerThread.id,
                  cause,
                }),
            ),
          ),
        startTurn: Effect.fn("ApiAdapterV2.startTurn")(
          function* (args) {
            if (!validateThread(args.providerThread))
              return yield* protocolError("The thread is not attached to this session");
            if (!args.message.text && args.message.attachments.length === 0)
              return yield* protocolError("The API provider needs a message to run");
            yield* ensureMcp(args.threadId);
            const text = yield* userText(args);
            yield* begin(args, (turn, loaded) => {
              loaded.messages.push({ role: "user", text });
              const tools = Effect.suspend(currentTools);
              return runAgentTurn(params(turn, loaded, tools));
            });
          },
          (effect, args) =>
            effect.pipe(
              Effect.mapError(
                (cause) =>
                  new ProviderAdapter.ProviderAdapterTurnStartError({
                    driver: API_PROVIDER,
                    threadId: args.threadId,
                    providerThreadId: args.providerThread.id,
                    runId: args.runId,
                    cause,
                  }),
              ),
            ),
        ),
        compactThread: Effect.fn("ApiAdapterV2.compactThread")(
          function* (args) {
            if (!validateThread(args.providerThread))
              return yield* protocolError("The thread is not attached to this session");
            yield* ensureMcp(args.threadId);
            yield* begin(args, (turn, loaded) =>
              compactHistory(params(turn, loaded, Effect.suspend(currentTools))).pipe(
                Effect.flatMap((compacted) =>
                  compacted
                    ? Effect.void
                    : Effect.fail(
                        new AgentTurnError({
                          message: "There is not enough conversation to compact yet.",
                        }),
                      ),
                ),
              ),
            );
          },
          (effect, args) =>
            effect.pipe(
              Effect.mapError(
                (cause) =>
                  new ProviderAdapter.ProviderAdapterTurnStartError({
                    driver: API_PROVIDER,
                    threadId: args.threadId,
                    providerThreadId: args.providerThread.id,
                    runId: args.runId,
                    cause,
                  }),
              ),
            ),
        ),
        steerTurn: (args) =>
          Effect.fail(
            new ProviderAdapter.ProviderAdapterSteerRunUnsupportedError({
              driver: API_PROVIDER,
              providerThreadId: args.providerThread.id,
            }),
          ),
        interruptTurn: Effect.fn("ApiAdapterV2.interruptTurn")(
          function* (args) {
            const turn = active;
            if (!turn) return;
            if (
              turn.providerTurn.id !== args.providerTurnId ||
              !validateThread(args.providerThread)
            )
              return yield* protocolError("This turn is no longer active");
            if (turn.fiber) yield* Fiber.interrupt(turn.fiber);
            yield* finish(turn, "interrupted");
          },
          (effect, args) =>
            effect.pipe(
              Effect.mapError(
                (cause) =>
                  new ProviderAdapter.ProviderAdapterInterruptError({
                    driver: API_PROVIDER,
                    providerThreadId: args.providerThread.id,
                    providerTurnId: args.providerTurnId,
                    cause,
                  }),
              ),
            ),
        ),
        respondToRuntimeRequest: Effect.fn("ApiAdapterV2.respondToRuntimeRequest")(
          function* (args) {
            const entry = pending.get(args.requestId);
            if (!entry) return yield* protocolError("This request is no longer pending");
            const decision: ApprovalDecision =
              args.decision === "accept" ||
              args.decision === "acceptForSession" ||
              args.decision === "cancel"
                ? args.decision
                : args.decision === "acceptAlways"
                  ? "acceptForSession"
                  : "decline";
            entry.response = args.decision ?? decision;
            yield* Deferred.succeed(entry.deferred, decision);
          },
          (effect, args) =>
            effect.pipe(
              Effect.mapError(
                (cause) =>
                  new ProviderAdapter.ProviderAdapterRuntimeRequestResponseError({
                    driver: API_PROVIDER,
                    requestId: args.requestId,
                    cause,
                  }),
              ),
            ),
        ),
        readThreadSnapshot: Effect.fn("ApiAdapterV2.readThreadSnapshot")(
          function* (args) {
            if (!validateThread(args.providerThread))
              return yield* protocolError("Snapshot requested for a different thread");
            const loaded = yield* loadHistory();
            const time = nowUtc();
            const messages = loaded.messages.flatMap(
              (message, index): Array<OrchestrationV2ConversationMessage> =>
                message.role === "tool" || message.text === ""
                  ? []
                  : [
                      {
                        id: idAllocator.derive.messageFromProviderItem({
                          driver: API_PROVIDER,
                          nativeItemId: `${options.instanceId}:${nativeThreadId()}:history:${index}`,
                        }),
                        threadId: args.providerThread.appThreadId ?? input.threadId,
                        runId: null,
                        nodeId: null,
                        role: message.role,
                        text: message.text,
                        attachments: [],
                        streaming: false,
                        createdBy: message.role === "user" ? "user" : "agent",
                        creationSource: "provider",
                        createdAt: time,
                        updatedAt: time,
                      },
                    ],
            );
            return {
              providerThread: args.providerThread,
              messages,
              runtimeRequests: [...pending.values()].map((entry) => entry.request),
            };
          },
          (effect, args) =>
            effect.pipe(
              Effect.mapError(
                (cause) =>
                  new ProviderAdapter.ProviderAdapterReadThreadSnapshotError({
                    driver: API_PROVIDER,
                    providerThreadId: args.providerThread.id,
                    cause,
                  }),
              ),
            ),
        ),
        rollbackThread: (args) =>
          Effect.fail(
            new ProviderAdapter.ProviderAdapterRollbackThreadError({
              driver: API_PROVIDER,
              providerThreadId: args.providerThread.id,
              checkpointId: args.target.checkpointId,
              cause: "The API provider does not support conversation rollback.",
            }),
          ),
        forkThread: (args) =>
          Effect.fail(
            new ProviderAdapter.ProviderAdapterForkThreadError({
              driver: API_PROVIDER,
              providerThreadId: args.sourceProviderThread.id,
              cause: "The API provider does not support native forks.",
            }),
          ),
      };
      return runtime;
    }),
  });
});
