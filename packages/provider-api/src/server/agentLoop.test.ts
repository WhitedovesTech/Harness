// @effect-diagnostics nodeBuiltinImport:off - Real files and a real shell prove the tools.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { assert, describe, expect, it } from "@effect/vitest";
import type { RuntimeMode } from "@ocean/contracts";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";

import { anthropicClient } from "./anthropic.ts";
import {
  compactHistory,
  requiresApproval,
  runAgentTurn,
  type AgentEvent,
  type AgentTurnParams,
  type ApprovalDecision,
} from "./agentLoop.ts";
import { SUMMARY_MARKER, SUMMARY_SYSTEM } from "./compaction.ts";
import {
  anthropicSseBody,
  sseBody,
  startFakeServer,
  testPlatform,
  type FakeServer,
  type Scripted,
} from "./fakeServer.testkit.ts";
import { emptyHistory, type History } from "./history.ts";
import { openAiClient } from "./openai.ts";
import { makeBuiltinTools } from "./tools.ts";
import type { ProtocolClient } from "./types.ts";

const API_KEY = "sk-test-super-secret-key-123";

const openAiToolTurn = (name: string, args: unknown, id = "call_1") =>
  sseBody([
    { choices: [{ delta: { content: "Working on it." } }] },
    {
      choices: [{ delta: { tool_calls: [{ index: 0, id, function: { name, arguments: "" } }] } }],
    },
    {
      choices: [
        {
          delta: {
            tool_calls: [{ index: 0, function: { arguments: JSON.stringify(args).slice(0, 12) } }],
          },
        },
      ],
    },
    {
      choices: [
        {
          delta: {
            tool_calls: [{ index: 0, function: { arguments: JSON.stringify(args).slice(12) } }],
          },
        },
      ],
    },
    { choices: [{ delta: {}, finish_reason: "tool_calls" }] },
    { choices: [], usage: { prompt_tokens: 40, completion_tokens: 15 } },
    "[DONE]",
  ]);
const openAiText = (text: string) =>
  sseBody([
    { choices: [{ delta: { content: text } }] },
    { choices: [{ delta: {}, finish_reason: "stop" }] },
    { choices: [], usage: { prompt_tokens: 60, completion_tokens: 5 } },
    "[DONE]",
  ]);

const anthropicToolTurn = (name: string, args: unknown, id = "toolu_1") => {
  const json = JSON.stringify(args);
  return anthropicSseBody([
    { type: "message_start", message: { usage: { input_tokens: 40, output_tokens: 1 } } },
    { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
    {
      type: "content_block_delta",
      index: 0,
      delta: { type: "text_delta", text: "Working on it." },
    },
    { type: "content_block_stop", index: 0 },
    {
      type: "content_block_start",
      index: 1,
      content_block: { type: "tool_use", id, name, input: {} },
    },
    {
      type: "content_block_delta",
      index: 1,
      delta: { type: "input_json_delta", partial_json: json.slice(0, 10) },
    },
    {
      type: "content_block_delta",
      index: 1,
      delta: { type: "input_json_delta", partial_json: json.slice(10) },
    },
    { type: "content_block_stop", index: 1 },
    { type: "message_delta", delta: { stop_reason: "tool_use" }, usage: { output_tokens: 15 } },
    { type: "message_stop" },
  ]);
};
const anthropicText = (text: string) =>
  anthropicSseBody([
    { type: "message_start", message: { usage: { input_tokens: 60, output_tokens: 1 } } },
    { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
    { type: "content_block_delta", index: 0, delta: { type: "text_delta", text } },
    { type: "content_block_stop", index: 0 },
    { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 5 } },
    { type: "message_stop" },
  ]);

interface Harness {
  readonly dir: string;
  readonly server: FakeServer;
  readonly events: Array<AgentEvent>;
  readonly history: History;
  readonly approvals: Array<{ kind: string; prompt: string }>;
  readonly params: (overrides?: Partial<AgentTurnParams>) => AgentTurnParams;
}

const withHarness = <A, E>(
  script: Array<Scripted>,
  client: ProtocolClient,
  options: {
    readonly mode?: RuntimeMode;
    readonly decision?: ApprovalDecision;
    readonly history?: History;
    readonly contextWindow?: number;
  },
  use: (harness: Harness) => Effect.Effect<A, E>,
) =>
  Effect.acquireUseRelease(
    Effect.promise(async () => ({
      dir: await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "ocean-api-loop-")),
      server: await startFakeServer(script),
    })),
    ({ dir, server }) => {
      const events: Array<AgentEvent> = [];
      const approvals: Array<{ kind: string; prompt: string }> = [];
      const history = options.history ?? emptyHistory();
      const harness: Harness = {
        dir,
        server,
        events,
        history,
        approvals,
        params: (overrides) => ({
          client,
          endpoint: { baseUrl: server.baseUrl, apiKey: API_KEY },
          model: "test-model",
          contextWindow: options.contextWindow ?? 128_000,
          system: "system prompt",
          history,
          getTools: Effect.succeed(makeBuiltinTools(testPlatform)),
          runtimeMode: options.mode ?? "full-access",
          cwd: dir,
          roots: [dir],
          env: process.env,
          platform: testPlatform,
          emit: (event) => events.push(event),
          approve: (request) =>
            Effect.sync(() => {
              approvals.push({ kind: request.kind, prompt: request.prompt });
              return options.decision ?? "accept";
            }),
          persist: Effect.void,
          ...overrides,
        }),
      };
      return use(harness);
    },
    ({ dir, server }) =>
      Effect.promise(async () => {
        await server.close();
        await NodeFSP.rm(dir, { recursive: true, force: true });
      }),
  );

const exists = (path: string) =>
  Effect.promise(() =>
    NodeFSP.access(path).then(
      () => true,
      () => false,
    ),
  );
const user = (text: string) => ({ role: "user", text }) as const;

describe("tool loop", () => {
  it.live("runs a recorded OpenAI-compatible tool turn to completion", () =>
    withHarness(
      [
        { body: openAiToolTurn("write_file", { path: "hello.txt", content: "hi there" }) },
        { body: openAiText("All done.") },
      ],
      openAiClient,
      {},
      (h) =>
        Effect.gen(function* () {
          h.history.messages.push(user("write hello"));
          const outcome = yield* runAgentTurn(h.params());
          assert.strictEqual(outcome, "completed");
          assert.strictEqual(
            yield* Effect.promise(() =>
              NodeFSP.readFile(NodePath.join(h.dir, "hello.txt"), "utf8"),
            ),
            "hi there",
          );
          assert.deepStrictEqual(
            h.history.messages.map((m) => m.role),
            ["user", "assistant", "tool", "assistant"],
          );
          const second = h.server.requests[1]!;
          assert.strictEqual(second.url, "/chat/completions");
          assert.strictEqual(second.headers.authorization, `Bearer ${API_KEY}`);
          const toolMessage = second.body.messages.find((m: any) => m.role === "tool");
          assert.strictEqual(toolMessage.tool_call_id, "call_1");
          assert.deepStrictEqual(
            h.events
              .filter((e) => e.type === "tool_start" || e.type === "tool_end")
              .map((e) => e.type),
            ["tool_start", "tool_end"],
          );
          assert.strictEqual(
            h.events.find((e) => e.type === "text_done" && e.text === "All done.") !== undefined,
            true,
          );
        }),
    ),
  );

  it.live("runs a recorded Anthropic tool turn with bash and returns the tool_result", () =>
    withHarness(
      [
        { body: anthropicToolTurn("bash", { command: "echo hello-from-tool" }) },
        { body: anthropicText("Echoed.") },
      ],
      anthropicClient,
      {},
      (h) =>
        Effect.gen(function* () {
          h.history.messages.push(user("run echo"));
          assert.strictEqual(yield* runAgentTurn(h.params()), "completed");
          const [first, second] = h.server.requests;
          assert.strictEqual(first!.url, "/messages");
          assert.strictEqual(first!.headers["x-api-key"], API_KEY);
          assert.strictEqual(first!.body.system, "system prompt");
          assert.strictEqual(first!.body.tools[0].name, "bash");
          const result = second!.body.messages.at(-1).content[0];
          assert.strictEqual(result.type, "tool_result");
          assert.strictEqual(result.tool_use_id, "toolu_1");
          expect(result.content).toContain("hello-from-tool");
          const end = h.events.find((e) => e.type === "tool_end");
          assert.strictEqual(end?.type === "tool_end" ? end.exitCode : undefined, 0);
        }),
    ),
  );

  it.live("edits a file by exact match and refuses an ambiguous match", () =>
    withHarness(
      [
        {
          body: openAiToolTurn("edit_file", { path: "a.txt", old_string: "x", new_string: "y" }),
        },
        { body: openAiText("Reported.") },
      ],
      openAiClient,
      {},
      (h) =>
        Effect.gen(function* () {
          yield* Effect.promise(() =>
            NodeFSP.writeFile(NodePath.join(h.dir, "a.txt"), "x and x", "utf8"),
          );
          h.history.messages.push(user("edit"));
          yield* runAgentTurn(h.params());
          const tool = h.history.messages.find((m) => m.role === "tool");
          assert.strictEqual(tool?.role === "tool" && tool.isError, true);
          expect(tool?.role === "tool" ? tool.content : "").toContain("matches 2 places");
          assert.strictEqual(
            yield* Effect.promise(() => NodeFSP.readFile(NodePath.join(h.dir, "a.txt"), "utf8")),
            "x and x",
          );
        }),
    ),
  );
});

describe("approval gating", () => {
  const tool = (kind: "command" | "file-change") =>
    makeBuiltinTools(testPlatform).find((t) => t.kind === kind)!;
  it.each([
    ["approval-required", "command", {}, true],
    ["approval-required", "file-change", { path: "a.txt" }, true],
    ["auto-accept-edits", "command", {}, true],
    ["auto-accept-edits", "file-change", { path: "a.txt" }, false],
    ["auto-accept-edits", "file-change", { path: "../outside.txt" }, true],
    ["full-access", "command", {}, false],
    ["full-access", "file-change", { path: "../outside.txt" }, false],
  ] as const)("%s / %s %j -> approval %s", (mode, kind, args, expected) => {
    const cwd = NodePath.join(NodeOS.tmpdir(), "ocean-api-approval-root");
    assert.strictEqual(requiresApproval(mode, tool(kind), args, cwd, [cwd]), expected);
  });

  it.live("a declined command does not run and the model is told", () =>
    withHarness(
      [
        { body: openAiToolTurn("write_file", { path: "no.txt", content: "x" }) },
        { body: openAiText("Understood.") },
      ],
      openAiClient,
      { mode: "approval-required", decision: "decline" },
      (h) =>
        Effect.gen(function* () {
          h.history.messages.push(user("write"));
          assert.strictEqual(yield* runAgentTurn(h.params()), "completed");
          assert.deepStrictEqual(h.approvals, [
            { kind: "file-change", prompt: "write_file: no.txt" },
          ]);
          assert.strictEqual(yield* exists(NodePath.join(h.dir, "no.txt")), false);
          const tool = h.history.messages.find((m) => m.role === "tool");
          expect(tool?.role === "tool" ? tool.content : "").toContain("declined");
        }),
    ),
  );

  it.live("accepting runs the command; cancelling ends the turn after answering the call", () =>
    Effect.gen(function* () {
      yield* withHarness(
        [{ body: openAiToolTurn("bash", { command: "echo ok" }) }, { body: openAiText("Fine.") }],
        openAiClient,
        { mode: "approval-required", decision: "accept" },
        (h) =>
          Effect.gen(function* () {
            h.history.messages.push(user("run"));
            assert.strictEqual(yield* runAgentTurn(h.params()), "completed");
            assert.strictEqual(h.approvals.length, 1);
          }),
      );
      yield* withHarness(
        [{ body: openAiToolTurn("bash", { command: "echo ok" }) }],
        openAiClient,
        { mode: "approval-required", decision: "cancel" },
        (h) =>
          Effect.gen(function* () {
            h.history.messages.push(user("run"));
            assert.strictEqual(yield* runAgentTurn(h.params()), "cancelled");
            assert.strictEqual(h.server.requests.length, 1);
            assert.strictEqual(h.history.messages.at(-1)?.role, "tool");
          }),
      );
    }),
  );
});

describe("compaction", () => {
  const longHistory = (): History => ({
    version: 1,
    messages: [
      user("first request ".repeat(120)),
      { role: "assistant", text: "first answer ".repeat(120), toolCalls: [] },
      user("second request ".repeat(120)),
      { role: "assistant", text: "second answer ".repeat(120), toolCalls: [] },
      user("third request"),
    ],
  });

  it.live("summarizes older turns with the same model once past 80% of the window", () =>
    withHarness(
      [{ body: openAiText("Summary: built the thing.") }, { body: openAiText("Continuing.") }],
      openAiClient,
      { history: longHistory(), contextWindow: 1_000 },
      (h) =>
        Effect.gen(function* () {
          assert.strictEqual(yield* runAgentTurn(h.params()), "completed");
          const [summaryRequest, nextRequest] = h.server.requests;
          assert.strictEqual(summaryRequest!.body.model, "test-model");
          assert.strictEqual(summaryRequest!.body.messages[0].content, SUMMARY_SYSTEM);
          assert.strictEqual(summaryRequest!.body.tools, undefined);
          const first = nextRequest!.body.messages[1];
          assert.strictEqual(first.role, "user");
          expect(first.content).toContain(SUMMARY_MARKER);
          expect(first.content).toContain("Summary: built the thing.");
          const compaction = h.events.find((e) => e.type === "compaction");
          assert.strictEqual(
            compaction?.type === "compaction" && compaction.afterTokens < compaction.beforeTokens,
            true,
          );
          assert.strictEqual(h.history.messages.at(-1)?.role, "assistant");
        }),
    ),
  );

  it.live("does not compact below the threshold", () =>
    withHarness(
      [{ body: openAiText("Hi.") }],
      openAiClient,
      { history: { version: 1, messages: [user("hello")] }, contextWindow: 128_000 },
      (h) =>
        Effect.gen(function* () {
          yield* runAgentTurn(h.params());
          assert.strictEqual(h.server.requests.length, 1);
          assert.strictEqual(
            h.events.some((e) => e.type === "compaction"),
            false,
          );
        }),
    ),
  );

  it.live("compactHistory reports nothing to fold on a short conversation", () =>
    withHarness([], openAiClient, { history: { version: 1, messages: [user("only")] } }, (h) =>
      Effect.gen(function* () {
        assert.strictEqual(yield* compactHistory(h.params()), false);
      }),
    ),
  );
});

describe("secrets and interrupts", () => {
  it.live("never lets the key reach events, history or the surfaced error", () =>
    withHarness(
      [{ status: 401, body: JSON.stringify({ error: `bad key ${API_KEY}` }) }],
      openAiClient,
      {},
      (h) =>
        Effect.gen(function* () {
          h.history.messages.push(user("hi"));
          const exit = yield* Effect.exit(runAgentTurn(h.params()));
          assert.strictEqual(Exit.isFailure(exit), true);
          const serialized = JSON.stringify([
            Exit.isFailure(exit) ? String(exit.cause) : "",
            h.events,
            h.history,
          ]);
          expect(serialized).not.toContain(API_KEY);
          expect(serialized).toContain("HTTP 401");
        }),
    ),
  );

  it.live("interrupting mid-stream closes the request", () =>
    withHarness(
      [
        {
          body: (response) => {
            response.write(sseBody([{ choices: [{ delta: { content: "partial" } }] }]));
          },
        },
      ],
      openAiClient,
      {},
      (h) =>
        Effect.gen(function* () {
          h.history.messages.push(user("hi"));
          const gotText = yield* Deferred.make<void>();
          const fiber = yield* runAgentTurn(
            h.params({
              emit: (event) => {
                h.events.push(event);
                if (event.type === "text_delta") Deferred.doneUnsafe(gotText, Effect.void);
              },
            }),
          ).pipe(Effect.forkChild);
          yield* Deferred.await(gotText);
          yield* Fiber.interrupt(fiber);
          yield* Effect.promise(() => h.server.closed);
          assert.deepStrictEqual(
            h.history.messages.map((m) => m.role),
            ["user"],
          );
        }),
    ),
  );

  it.live("interrupting mid-tool kills the running command", () =>
    withHarness(
      [
        {
          body: openAiToolTurn("bash", {
            command: testPlatform === "win32" ? "Start-Sleep -Seconds 60" : "sleep 60",
          }),
        },
      ],
      openAiClient,
      {},
      (h) =>
        Effect.gen(function* () {
          h.history.messages.push(user("sleep"));
          const started = yield* Deferred.make<void>();
          const fiber = yield* runAgentTurn(
            h.params({
              emit: (event) => {
                h.events.push(event);
                if (event.type === "tool_start") Deferred.doneUnsafe(started, Effect.void);
              },
            }),
          ).pipe(Effect.forkChild);
          yield* Deferred.await(started);
          // Interrupt waits for the tool to settle, which needs the child to die.
          yield* Fiber.interrupt(fiber);
          assert.strictEqual(
            h.events.some((e) => e.type === "tool_end"),
            false,
          );
        }),
    ),
  );
});
