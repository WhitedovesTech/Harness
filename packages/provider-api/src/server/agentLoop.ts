import type { RuntimeMode } from "@ocean/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import {
  applyCompaction,
  estimateRequestTokens,
  planCompaction,
  shouldCompact,
  summarizeMessages,
} from "./compaction.ts";
import type { History } from "./history.ts";
import {
  fileChangePath,
  isInsideRoots,
  resolveToolPath,
  type ToolDefinition,
  type ToolKind,
  type ToolResult,
} from "./tools.ts";
import {
  ApiHttpError,
  type Endpoint,
  type ProtocolClient,
  type ToolCall,
  type ToolSpec,
} from "./types.ts";

export type ApprovalDecision = "accept" | "acceptForSession" | "decline" | "cancel";

export interface ApprovalRequest {
  readonly callId: string;
  readonly tool: string;
  readonly kind: "command" | "file-change";
  readonly prompt: string;
}

export type AgentEvent =
  | { readonly type: "text_delta"; readonly itemId: string; readonly delta: string }
  | { readonly type: "reasoning_delta"; readonly itemId: string; readonly delta: string }
  | { readonly type: "text_done"; readonly itemId: string; readonly text: string }
  | { readonly type: "reasoning_done"; readonly itemId: string; readonly text: string }
  | {
      readonly type: "tool_start";
      readonly callId: string;
      readonly name: string;
      readonly kind: ToolKind;
      readonly args: Record<string, unknown>;
    }
  | { readonly type: "tool_output"; readonly callId: string; readonly chunk: string }
  | {
      readonly type: "tool_end";
      readonly callId: string;
      readonly name: string;
      readonly kind: ToolKind;
      readonly args: Record<string, unknown>;
      readonly content: string;
      readonly status: "completed" | "failed" | "cancelled";
      readonly exitCode?: number | undefined;
    }
  | {
      readonly type: "usage";
      readonly contextTokens: number;
      readonly contextWindow: number;
      readonly inputTokens?: number | undefined;
      readonly outputTokens?: number | undefined;
    }
  | {
      readonly type: "compaction";
      readonly summary: string;
      readonly beforeTokens: number;
      readonly afterTokens: number;
    };

export class AgentTurnError extends Schema.TaggedError<AgentTurnError>()("AgentTurnError", {
  message: Schema.String,
  status: Schema.optional(Schema.Number),
}) {}

export interface AgentTurnParams {
  readonly client: ProtocolClient;
  readonly endpoint: Endpoint;
  readonly model: string;
  readonly contextWindow: number;
  readonly maxOutputTokens?: number | undefined;
  readonly system: string;
  readonly history: History;
  readonly getTools: Effect.Effect<ReadonlyArray<ToolDefinition>>;
  readonly runtimeMode: RuntimeMode;
  readonly cwd: string;
  readonly roots: ReadonlyArray<string>;
  readonly env: NodeJS.ProcessEnv;
  readonly platform: NodeJS.Platform;
  readonly emit: (event: AgentEvent) => void;
  readonly approve: (request: ApprovalRequest) => Effect.Effect<ApprovalDecision>;
  readonly persist: Effect.Effect<void>;
  /** Called after each tool runs, so the adapter can refresh tools a call may have unlocked. */
  readonly afterTool?: ((name: string) => Effect.Effect<void>) | undefined;
  readonly maxSteps?: number | undefined;
}

const isApiHttpError = Schema.is(ApiHttpError);

export type AgentTurnOutcome = "completed" | "cancelled";

const DEFAULT_MAX_STEPS = 200;

const describeError = (error: unknown): { message: string; status?: number } => {
  if (isApiHttpError(error)) return { message: error.message, status: error.status };
  return { message: error instanceof Error ? error.message : "The request failed." };
};

const toSpecs = (tools: ReadonlyArray<ToolDefinition>): ReadonlyArray<ToolSpec> =>
  tools.map((tool) => tool.spec);

const parseArguments = (
  raw: string,
): { readonly args: Record<string, unknown> } | { readonly error: string } => {
  try {
    const value: unknown = JSON.parse(raw === "" ? "{}" : raw);
    if (value === null || typeof value !== "object" || Array.isArray(value))
      return { error: "Tool arguments must be a JSON object." };
    return { args: value as Record<string, unknown> };
  } catch (error) {
    return { error: `Tool arguments were not valid JSON: ${(error as Error).message}` };
  }
};

export const requiresApproval = (
  mode: RuntimeMode,
  tool: ToolDefinition,
  args: Record<string, unknown>,
  cwd: string,
  roots: ReadonlyArray<string>,
): boolean => {
  if (mode === "full-access") return false;
  if (tool.kind === "command") return true;
  if (tool.kind !== "file-change") return false;
  if (mode !== "auto-accept-edits") return true;
  const path = fileChangePath(args);
  return path === undefined || !isInsideRoots(roots, resolveToolPath(cwd, path));
};

/** Folds older turns into a summary written by the conversation's own model. */
export const compactHistory = Effect.fn("AgentLoop.compactHistory")(function* (
  params: Pick<
    AgentTurnParams,
    | "client"
    | "endpoint"
    | "model"
    | "contextWindow"
    | "maxOutputTokens"
    | "system"
    | "history"
    | "getTools"
    | "emit"
    | "persist"
  >,
) {
  const { history } = params;
  const cut = planCompaction(history.messages, params.contextWindow);
  if (cut === undefined) return false;
  const tools = toSpecs(yield* params.getTools);
  const beforeTokens = estimateRequestTokens(params.system, tools, history);
  const summary = yield* Effect.tryPromise({
    try: (signal) =>
      summarizeMessages({
        client: params.client,
        endpoint: params.endpoint,
        model: params.model,
        messages: history.messages.slice(0, cut),
        contextWindow: params.contextWindow,
        maxOutputTokens: params.maxOutputTokens,
        signal,
      }),
    catch: (error) =>
      new AgentTurnError({
        message: `Could not compact the conversation: ${describeError(error).message}`,
      }),
  });
  history.messages = applyCompaction(history.messages, cut, summary);
  history.lastPromptTokens = undefined;
  history.lastPromptMessageCount = undefined;
  const afterTokens = estimateRequestTokens(params.system, tools, history);
  params.emit({ type: "compaction", summary, beforeTokens, afterTokens });
  yield* params.persist;
  return true;
});

export const runAgentTurn = Effect.fn("AgentLoop.runAgentTurn")(function* (
  params: AgentTurnParams,
): Effect.fn.Return<AgentTurnOutcome, AgentTurnError> {
  const { history } = params;
  const maxSteps = params.maxSteps ?? DEFAULT_MAX_STEPS;
  for (let step = 0; step < maxSteps; step++) {
    let tools = yield* params.getTools;
    if (shouldCompact(params.system, toSpecs(tools), history, params.contextWindow)) {
      yield* compactHistory(params);
      tools = yield* params.getTools;
    }

    const textId = `text-${step}`;
    const reasoningId = `reasoning-${step}`;
    const streamed = yield* Effect.tryPromise({
      try: async (signal) => {
        let text = "";
        let reasoning = "";
        const calls: Array<ToolCall> = [];
        let inputTokens: number | undefined;
        let outputTokens: number | undefined;
        const request = {
          model: params.model,
          system: params.system,
          messages: history.messages,
          tools: toSpecs(tools),
          maxOutputTokens: params.maxOutputTokens,
        };
        for await (const event of params.client.stream(params.endpoint, request, signal)) {
          if (event.type === "text") {
            text += event.delta;
            params.emit({ type: "text_delta", itemId: textId, delta: event.delta });
          } else if (event.type === "reasoning") {
            reasoning += event.delta;
            params.emit({ type: "reasoning_delta", itemId: reasoningId, delta: event.delta });
          } else if (event.type === "tool_call") {
            calls.push(event.call);
          } else if (event.type === "usage") {
            inputTokens = event.inputTokens ?? inputTokens;
            outputTokens = event.outputTokens ?? outputTokens;
          }
        }
        return { text, reasoning, calls, inputTokens, outputTokens };
      },
      catch: (error) => new AgentTurnError(describeError(error)),
    });

    if (streamed.reasoning !== "")
      params.emit({ type: "reasoning_done", itemId: reasoningId, text: streamed.reasoning });
    if (streamed.text !== "")
      params.emit({ type: "text_done", itemId: textId, text: streamed.text });
    history.messages.push({
      role: "assistant",
      text: streamed.text,
      toolCalls: streamed.calls,
    });
    if (streamed.inputTokens !== undefined) {
      history.lastPromptTokens = streamed.inputTokens + (streamed.outputTokens ?? 0);
      history.lastPromptMessageCount = history.messages.length;
    }
    params.emit({
      type: "usage",
      contextTokens: estimateRequestTokens(params.system, toSpecs(tools), history),
      contextWindow: params.contextWindow,
      inputTokens: streamed.inputTokens,
      outputTokens: streamed.outputTokens,
    });
    yield* params.persist;

    if (streamed.calls.length === 0) return "completed";

    let cancelled = false;
    for (const call of streamed.calls) {
      const result = cancelled
        ? ({ content: "The user cancelled this run.", isError: true } satisfies ToolResult)
        : yield* runToolCall(params, tools, call);
      if (result.cancelled) cancelled = true;
      history.messages.push({
        role: "tool",
        toolCallId: call.id,
        name: call.name,
        content: result.content,
        isError: result.isError,
      });
    }
    yield* params.persist;
    if (cancelled) return "cancelled";
  }
  return yield* new AgentTurnError({
    message: `The agent stopped after ${maxSteps} steps without finishing.`,
  });
});

const runToolCall = Effect.fn("AgentLoop.runToolCall")(function* (
  params: AgentTurnParams,
  tools: ReadonlyArray<ToolDefinition>,
  call: ToolCall,
): Effect.fn.Return<ToolResult & { readonly cancelled?: boolean }> {
  const tool = tools.find((candidate) => candidate.spec.name === call.name);
  const parsed = parseArguments(call.arguments);
  const args = "args" in parsed ? parsed.args : {};
  const kind: ToolKind = tool?.kind ?? "mcp";
  const end = (result: ToolResult, status: "completed" | "failed" | "cancelled"): ToolResult => {
    params.emit({
      type: "tool_end",
      callId: call.id,
      name: call.name,
      kind,
      args,
      content: result.content,
      status,
      exitCode: result.exitCode,
    });
    return result;
  };
  params.emit({ type: "tool_start", callId: call.id, name: call.name, kind, args });
  if (!tool) return end({ content: `Unknown tool: ${call.name}`, isError: true }, "failed");
  if ("error" in parsed) return end({ content: parsed.error, isError: true }, "failed");

  if (requiresApproval(params.runtimeMode, tool, args, params.cwd, params.roots)) {
    const decision = yield* params.approve({
      callId: call.id,
      tool: call.name,
      kind: tool.kind === "command" ? "command" : "file-change",
      prompt:
        tool.kind === "command"
          ? String(args.command ?? "")
          : `${call.name}: ${fileChangePath(args) ?? "(no path)"}`,
    });
    if (decision === "decline")
      return end({ content: "The user declined this action.", isError: true }, "cancelled");
    if (decision === "cancel")
      return {
        ...end({ content: "The user cancelled this run.", isError: true }, "cancelled"),
        cancelled: true,
      };
  }

  const result = yield* Effect.tryPromise({
    try: (signal) =>
      tool.run(args, {
        cwd: params.cwd,
        env: params.env,
        platform: params.platform,
        signal,
        onOutput: (chunk) => params.emit({ type: "tool_output", callId: call.id, chunk }),
      }),
    catch: (error): ToolResult => ({
      content: `Tool failed: ${describeError(error).message}`,
      isError: true,
    }),
  }).pipe(Effect.catch((failed) => Effect.succeed(failed)));
  if (params.afterTool) yield* params.afterTool(call.name);
  return end(result, result.isError ? "failed" : "completed");
});
