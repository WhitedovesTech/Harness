// @effect-diagnostics nodeBuiltinImport:off - Real files back the saved conversation.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, expect, it } from "@effect/vitest";
import {
  MessageId,
  NodeId,
  ProjectId,
  ProviderInstanceId,
  ProviderSessionId,
  RunAttemptId,
  RunId,
  ThreadId,
  type OrchestrationV2AppThread,
  type OrchestrationV2ProviderThread,
  type RuntimeMode,
} from "@ocean/contracts";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import * as IdAllocator from "@ocean/provider-core/server/IdAllocator";
import * as McpProviderSessions from "@ocean/provider-core/server/McpProviderSessions";
import * as ProviderAdapter from "@ocean/provider-core/server/ProviderAdapter";
import * as TestProviderHost from "@ocean/provider-testing/TestProviderHost";

import { ApiSettings } from "../settings.ts";
import { makeApiAdapterV2 } from "./adapter.ts";
import { sseBody, startFakeServer, type Scripted } from "./fakeServer.testkit.ts";

const decodeSettings = Schema.decodeEffect(ApiSettings);

const testLayer = Layer.mergeAll(
  NodeServices.layer,
  IdAllocator.layer,
  McpProviderSessions.layer,
  TestProviderHost.layer().pipe(Layer.provide(NodeServices.layer)),
);

const API_KEY = "sk-adapter-secret-key-456";
const INSTANCE_ID = ProviderInstanceId.make("api_test");
const THREAD_ID = ThreadId.make("thread-api-test");
const MODEL = "test-model";

const toolTurn = (name: string, args: unknown) =>
  sseBody([
    { choices: [{ delta: { content: "On it." } }] },
    {
      choices: [
        {
          delta: {
            tool_calls: [
              { index: 0, id: "call_1", function: { name, arguments: JSON.stringify(args) } },
            ],
          },
        },
      ],
    },
    { choices: [{ delta: {}, finish_reason: "tool_calls" }] },
    { choices: [], usage: { prompt_tokens: 30, completion_tokens: 9 } },
    "[DONE]",
  ]);
const textTurn = (text: string) =>
  sseBody([
    { choices: [{ delta: { content: text } }] },
    { choices: [{ delta: {}, finish_reason: "stop" }] },
    "[DONE]",
  ]);

type Event = ProviderAdapter.ProviderAdapterV2Event;

const runtimePolicyFor = (
  cwd: string,
  runtimeMode: RuntimeMode,
  contextLevel?: "lean" | "guided",
) =>
  ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
    runtimeMode,
    interactionMode: "default",
    cwd,
    ...(contextLevel === undefined ? {} : { contextLevel }),
  });

const withAdapter = <A, E, R>(
  script: Array<Scripted>,
  options: { readonly mode: RuntimeMode; readonly contextLevel?: "lean" | "guided" },
  use: (harness: {
    readonly dir: string;
    readonly historyDirectory: string;
    readonly events: Array<Event>;
    readonly waitFor: (predicate: (event: Event) => boolean) => Effect.Effect<Event>;
    readonly runtime: ProviderAdapter.ProviderAdapterV2SessionRuntime;
    readonly providerThread: OrchestrationV2ProviderThread;
    readonly turn: (
      text: string,
      ordinal?: number,
    ) => Effect.Effect<ProviderAdapter.ProviderAdapterV2TurnInput>;
    readonly server: Awaited<ReturnType<typeof startFakeServer>>;
    readonly open: () => Effect.Effect<
      ProviderAdapter.ProviderAdapterV2SessionRuntime,
      ProviderAdapter.ProviderAdapterV2Error,
      R | import("effect/Scope").Scope
    >;
  }) => Effect.Effect<A, E, R>,
) =>
  Effect.scoped(
    Effect.gen(function* () {
      const dir = yield* Effect.promise(() =>
        NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "ocean-api-adapter-")),
      );
      const historyDirectory = NodePath.join(dir, ".history");
      const server = yield* Effect.promise(() => startFakeServer(script));
      yield* Effect.addFinalizer(() =>
        Effect.promise(async () => {
          await server.close();
          await NodeFSP.rm(dir, { recursive: true, force: true });
        }),
      );
      const settings = yield* decodeSettings({
        preset: "custom",
        baseUrl: server.baseUrl,
        apiKey: API_KEY,
        models: [{ slug: MODEL }],
      });
      const adapter = yield* makeApiAdapterV2({
        instanceId: INSTANCE_ID,
        settings,
        environment: process.env,
        historyDirectory,
        flushIntervalMs: 0,
      });
      const policy = runtimePolicyFor(dir, options.mode, options.contextLevel);
      const selection = { instanceId: INSTANCE_ID, model: MODEL };
      const events: Array<Event> = [];
      const listeners: Array<{
        readonly predicate: (event: Event) => boolean;
        readonly done: Deferred.Deferred<Event>;
      }> = [];
      const open = Effect.fnUntraced(function* () {
        const runtime = yield* adapter.openSession({
          threadId: THREAD_ID,
          providerSessionId: ProviderSessionId.make(`session-${events.length}`),
          modelSelection: selection,
          runtimePolicy: policy,
        });
        yield* runtime.events.pipe(
          Stream.runForEach((event) =>
            Effect.sync(() => {
              events.push(event);
              for (const listener of listeners.slice()) {
                if (listener.predicate(event)) {
                  listeners.splice(listeners.indexOf(listener), 1);
                  Deferred.doneUnsafe(listener.done, Effect.succeed(event));
                }
              }
            }),
          ),
          Effect.forkScoped,
        );
        return runtime;
      });
      const runtime = yield* open();
      const providerThread = yield* runtime.ensureThread({
        threadId: THREAD_ID,
        modelSelection: selection,
        runtimePolicy: policy,
      });
      const waitFor = (predicate: (event: Event) => boolean) =>
        Effect.gen(function* () {
          const seen = events.find(predicate);
          if (seen) return seen;
          const done = yield* Deferred.make<Event>();
          listeners.push({ predicate, done });
          return yield* Deferred.await(done);
        });
      const turn = Effect.fnUntraced(function* (text: string, ordinal = 1) {
        const now = yield* DateTime.now;
        const appThread: OrchestrationV2AppThread = {
          id: THREAD_ID,
          projectId: ProjectId.make("project-api-test"),
          title: "API test",
          createdBy: "user",
          creationSource: "web",
          providerInstanceId: INSTANCE_ID,
          modelSelection: selection,
          runtimeMode: policy.runtimeMode,
          interactionMode: policy.interactionMode,
          branch: null,
          worktreePath: null,
          activeProviderThreadId: providerThread.id,
          lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: THREAD_ID },
          forkedFrom: null,
          createdAt: now,
          updatedAt: now,
          archivedAt: null,
          settledOverride: null,
          settledAt: null,
          lastVisitedAt: null,
          deletedAt: null,
        };
        return {
          appThread,
          threadId: THREAD_ID,
          runId: RunId.make(`run-${ordinal}`),
          runOrdinal: ordinal,
          providerTurnOrdinal: ordinal,
          attemptId: RunAttemptId.make(`attempt-${ordinal}`),
          rootNodeId: NodeId.make(`root-${ordinal}`),
          providerThread,
          message: {
            messageId: MessageId.make(`message-${ordinal}`),
            text,
            attachments: [],
            createdBy: "user" as const,
            creationSource: "web" as const,
          },
          modelSelection: selection,
          runtimePolicy: policy,
        } satisfies ProviderAdapter.ProviderAdapterV2TurnInput;
      });
      return yield* use({
        dir,
        historyDirectory,
        events,
        waitFor,
        runtime,
        providerThread,
        turn,
        server,
        open,
      });
    }),
  ).pipe(Effect.provide(testLayer));

const terminal = (event: Event) => event.type === "turn.terminal";
const exists = (path: string) =>
  Effect.promise(() =>
    NodeFSP.access(path).then(
      () => true,
      () => false,
    ),
  );

describe("ApiAdapterV2", () => {
  it.live.each(["lean", "guided"] as const)(
    "sends the %s system prompt and the same tools",
    (contextLevel) =>
      withAdapter([{ body: textTurn("Done.") }], { mode: "full-access", contextLevel }, (h) =>
        Effect.gen(function* () {
          yield* h.runtime.startTurn(yield* h.turn("hello"));
          yield* h.waitFor(terminal);
          const request = h.server.requests[0]!.body;
          const system = String(request.messages[0].content);
          assert.include(system, "<runtime_info>");
          assert.include(system, "Never ask for or repeat API keys");
          assert.strictEqual(system.includes("- bash runs one command"), contextLevel === "guided");
          assert.strictEqual(system.includes("<pull_request_linking>"), contextLevel === "guided");
          const tools = request.tools.map(
            (tool: { function: { name: string } }) => tool.function.name,
          );
          assert.includeMembers(tools, ["bash", "read_file", "edit_file", "write_file"]);
        }),
      ),
  );

  it.live(
    "runs a tool turn, persists the conversation and resumes it, without leaking the key",
    () =>
      withAdapter(
        [
          { body: toolTurn("write_file", { path: "out.txt", content: "data" }) },
          { body: textTurn("Finished.") },
        ],
        { mode: "full-access" },
        (h) =>
          Effect.gen(function* () {
            yield* h.runtime.startTurn(yield* h.turn("create out.txt"));
            const end = yield* h.waitFor(terminal);
            assert.strictEqual(end.type === "turn.terminal" ? end.status : undefined, "completed");
            assert.strictEqual(yield* exists(NodePath.join(h.dir, "out.txt")), true);

            const items = h.events.flatMap((e) =>
              e.type === "turn_item.updated" ? [e.turnItem] : [],
            );
            const final = items.filter((i) => i.type === "assistant_message" && !i.streaming);
            assert.deepStrictEqual(
              final.map((i) => (i.type === "assistant_message" ? i.text : "")),
              ["On it.", "Finished."],
            );
            const change = items.find((i) => i.type === "file_change");
            assert.strictEqual(
              change?.type === "file_change" ? change.fileName : undefined,
              "out.txt",
            );
            assert.strictEqual(change?.status, "running");
            assert.strictEqual(
              items.some((i) => i.type === "file_change" && i.status === "completed"),
              true,
            );
            assert.strictEqual(
              h.events.some(
                (e) =>
                  e.type === "provider_thread.updated" && e.providerThread.contextUsage != null,
              ),
              true,
            );

            expect(JSON.stringify(h.events)).not.toContain(API_KEY);

            // A fresh session attached to the same provider thread sees the saved conversation.
            const resumed = yield* h.open();
            yield* resumed.resumeThread({ providerThread: h.providerThread, threadId: THREAD_ID });
            const snapshot = yield* resumed.readThreadSnapshot({
              providerThread: h.providerThread,
            });
            assert.deepStrictEqual(
              snapshot.messages.map((m) => [m.role, m.text]),
              [
                ["user", "create out.txt"],
                ["assistant", "On it."],
                ["assistant", "Finished."],
              ],
            );
            expect(JSON.stringify(snapshot)).not.toContain(API_KEY);
            const files = yield* Effect.promise(() => NodeFSP.readdir(h.historyDirectory));
            assert.strictEqual(files.length, 1);
            expect(
              yield* Effect.promise(() =>
                NodeFSP.readFile(NodePath.join(h.historyDirectory, files[0]!), "utf8"),
              ),
            ).not.toContain(API_KEY);
          }),
      ),
  );

  it.live("asks before editing in approval-required mode and honours the answer", () =>
    withAdapter(
      [
        { body: toolTurn("write_file", { path: "denied.txt", content: "x" }) },
        { body: textTurn("Skipped it.") },
      ],
      { mode: "approval-required" },
      (h) =>
        Effect.gen(function* () {
          yield* h.runtime.startTurn(yield* h.turn("write denied.txt"));
          const request = yield* h.waitFor(
            (e) => e.type === "runtime_request.updated" && e.runtimeRequest.status === "pending",
          );
          assert.strictEqual(
            request.type === "runtime_request.updated" ? request.runtimeRequest.kind : undefined,
            "file-change",
          );
          yield* h.waitFor(
            (e) => e.type === "provider_session.updated" && e.providerSession.status === "waiting",
          );
          assert.strictEqual(yield* exists(NodePath.join(h.dir, "denied.txt")), false);
          yield* h.runtime.respondToRuntimeRequest({
            requestId: (request as Extract<Event, { type: "runtime_request.updated" }>)
              .runtimeRequest.id,
            decision: "decline",
          });
          const end = yield* h.waitFor(terminal);
          assert.strictEqual(end.type === "turn.terminal" ? end.status : undefined, "completed");
          assert.strictEqual(yield* exists(NodePath.join(h.dir, "denied.txt")), false);
          assert.strictEqual(
            h.events.some(
              (e) =>
                e.type === "runtime_request.updated" &&
                e.runtimeRequest.status === "resolved" &&
                e.runtimeRequest.decision === "decline",
            ),
            true,
          );
        }),
    ),
  );

  it.live("stops mid-stream and settles the turn as interrupted", () =>
    withAdapter(
      [
        {
          body: (response) => {
            response.write(sseBody([{ choices: [{ delta: { content: "thinking out loud" } }] }]));
          },
        },
      ],
      { mode: "full-access" },
      (h) =>
        Effect.gen(function* () {
          const input = yield* h.turn("go");
          yield* h.runtime.startTurn(input);
          const running = yield* h.waitFor(
            (e) => e.type === "turn_item.updated" && e.turnItem.type === "assistant_message",
          );
          assert.strictEqual(running.type, "turn_item.updated");
          const providerTurn = (yield* h.waitFor(
            (e) => e.type === "provider_turn.updated",
          )) as Extract<Event, { type: "provider_turn.updated" }>;
          yield* h.runtime.interruptTurn({
            providerThread: h.providerThread,
            providerTurnId: providerTurn.providerTurn.id,
          });
          const end = yield* h.waitFor(terminal);
          assert.strictEqual(end.type === "turn.terminal" ? end.status : undefined, "interrupted");
          const last = h.events.findLast(
            (e) => e.type === "turn_item.updated" && e.turnItem.type === "assistant_message",
          );
          assert.strictEqual(
            last?.type === "turn_item.updated" ? last.turnItem.status : undefined,
            "interrupted",
          );
        }),
    ),
  );

  it.live("reports a rejected key as a failed turn without echoing it", () =>
    withAdapter(
      [
        {
          status: 401,
          body: JSON.stringify({ error: { message: `Incorrect API key ${API_KEY}` } }),
        },
      ],
      { mode: "full-access" },
      (h) =>
        Effect.gen(function* () {
          yield* h.runtime.startTurn(yield* h.turn("hello"));
          const end = yield* h.waitFor(terminal);
          assert.strictEqual(end.type === "turn.terminal" ? end.status : undefined, "failed");
          assert.strictEqual(
            end.type === "turn.terminal" && end.status === "failed" ? end.failure.class : undefined,
            "permission_error",
          );
          const serialized = JSON.stringify(h.events);
          expect(serialized).not.toContain(API_KEY);
          expect(serialized).toContain("HTTP 401");
        }),
    ),
  );
});
