import { assert, it } from "@effect/vitest";
import {
  CommandId,
  EventId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ThreadId,
} from "@ocean/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import { CodexProviderCapabilitiesV2 } from "./Adapters/CodexAdapterV2.ts";
import * as EventSink from "./EventSink.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as ProviderReplayHarness from "./testkit/ProviderReplayHarness.ts";
import type * as ProviderAdapter from "@ocean/provider-core/server/ProviderAdapter";

const instanceId = ProviderInstanceId.make("codex");
const adapter = {
  instanceId,
  driver: ProviderDriverKind.make("codex"),
  getCapabilities: () => Effect.succeed(CodexProviderCapabilitiesV2),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" as const }),
  openSession: () => Effect.die("No provider process needed for metadata commands"),
} as ProviderAdapter.ProviderAdapterV2["Service"];
const layerDatabase = SqlitePersistence.layerMemory;
const layerTest = Layer.mergeAll(
  layerDatabase,
  ProjectionStore.layer.pipe(Layer.provide(layerDatabase)),
  ProviderReplayHarness.layerWithRegistry(
    { name: "thread-context-level" },
    ProviderAdapterRegistry.layerFromAdapters([adapter]),
    { databaseLayer: layerDatabase, runEffectWorker: false },
  ),
);

const createThread = (threadId: ThreadId) =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    yield* orchestrator.dispatch({
      type: "thread.create",
      commandId: CommandId.make(`create:${threadId}`),
      threadId,
      projectId: ProjectId.make("project:thread-context-level"),
      title: "Context",
      modelSelection: { instanceId, model: "gpt-5" },
      runtimeMode: "approval-required",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      createdBy: "user",
      creationSource: "web",
    });
  });

const setLevel = (threadId: ThreadId, id: string, contextLevel: "auto" | "lean" | "guided") =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    return yield* orchestrator.dispatch({
      type: "thread.context-level.set",
      commandId: CommandId.make(id),
      threadId,
      contextLevel,
    });
  });

it.layer(layerTest)("thread context level", (it) => {
  it.effect("starts unset and records the level a user sets", () =>
    Effect.gen(function* () {
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      const threadId = ThreadId.make("thread:context-set");
      yield* createThread(threadId);
      assert.isUndefined((yield* projections.getThread(threadId)).contextLevel);

      yield* setLevel(threadId, "context-set:lean", "lean");
      assert.equal((yield* projections.getThread(threadId)).contextLevel, "lean");
      yield* setLevel(threadId, "context-set:guided", "guided");
      assert.equal((yield* projections.getThread(threadId)).contextLevel, "guided");
      yield* setLevel(threadId, "context-set:auto", "auto");
      assert.equal((yield* projections.getThread(threadId)).contextLevel, "auto");
    }),
  );

  it.effect("refuses Lean once a turn ran with Guided, but still allows Guided", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      const sink = yield* EventSink.EventSinkV2;
      const threadId = ThreadId.make("thread:context-locked");
      yield* createThread(threadId);
      yield* setLevel(threadId, "context-locked:lean", "lean");
      yield* setLevel(threadId, "context-locked:guided", "guided");

      yield* sink.write({
        events: [
          {
            id: EventId.make("event:context-locked:guided-turn"),
            type: "thread.metadata-updated",
            threadId,
            occurredAt: yield* DateTime.now,
            payload: { ...(yield* projections.getThread(threadId)), guidedTurnSeen: true },
          },
        ],
      });

      const refused = yield* setLevel(threadId, "context-locked:back-to-lean", "lean").pipe(
        Effect.flip,
      );
      assert.equal(refused._tag, "OrchestratorContextLevelLockedError");
      assert.equal((yield* projections.getThread(threadId)).contextLevel, "guided");

      yield* setLevel(threadId, "context-locked:auto", "auto");
      yield* setLevel(threadId, "context-locked:guided-again", "guided");
      const thread = yield* orchestrator.getThreadRecords(threadId, []);
      assert.equal(thread.thread.contextLevel, "guided");
      assert.isTrue(thread.thread.guidedTurnSeen);
      const shell = yield* projections.getThreadShell(threadId);
      assert.equal(shell?.contextLevel, "guided");
      assert.isTrue(shell?.guidedTurnSeen);
    }),
  );

  it.effect("allows Lean while no turn has run with Guided", () =>
    Effect.gen(function* () {
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      const threadId = ThreadId.make("thread:context-unlocked");
      yield* createThread(threadId);
      yield* setLevel(threadId, "context-unlocked:guided", "guided");
      yield* setLevel(threadId, "context-unlocked:lean", "lean");
      assert.equal((yield* projections.getThread(threadId)).contextLevel, "lean");
    }),
  );
});
