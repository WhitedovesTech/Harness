import {
  OrchestratorMcpFailure,
  type AppState,
  type PanelControlAction,
  type PanelControlRequest,
  type PanelControlResponse,
  type ThreadId,
} from "@ocean/contracts";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";

interface Client {
  readonly sessionId: string;
  readonly queue: Queue.Queue<PanelControlRequest>;
  pending?: { requestId: string; result: Deferred.Deferred<PanelControlResponse> };
}

export class PanelControl extends Context.Service<
  PanelControl,
  {
    readonly subscribe: (
      sessionId: string,
      threadId: ThreadId,
    ) => Stream.Stream<PanelControlRequest>;
    readonly respond: (sessionId: string, response: PanelControlResponse) => Effect.Effect<void>;
    readonly control: (
      threadId: ThreadId,
      command: PanelControlAction,
    ) => Effect.Effect<AppState | undefined, OrchestratorMcpFailure>;
  }
>()("ocean/mcp/PanelControl") {}

const make = Effect.gen(function* () {
  const random = yield* SecureRandom.SecureRandom;
  const clients = new Map<ThreadId, Set<Client>>();
  const pending = new Map<string, Client>();
  const fail = (message: string) =>
    new OrchestratorMcpFailure({ code: "orchestration_error", message });

  const subscribe = (sessionId: string, threadId: ThreadId) =>
    Stream.unwrap(
      Effect.acquireRelease(
        Effect.gen(function* () {
          const queue = yield* Queue.dropping<PanelControlRequest>(1);
          const client: Client = { sessionId, queue };
          const viewers = clients.get(threadId) ?? new Set();
          viewers.add(client);
          clients.set(threadId, viewers);
          return client;
        }),
        (client) =>
          Effect.gen(function* () {
            const viewers = clients.get(threadId);
            viewers?.delete(client);
            if (viewers?.size === 0) clients.delete(threadId);
            if (client.pending)
              yield* Deferred.succeed(client.pending.result, {
                requestId: client.pending.requestId,
                applied: false,
              });
            yield* Queue.shutdown(client.queue);
          }),
      ).pipe(Effect.map((client) => Stream.fromQueue(client.queue))),
    );

  const respond = Effect.fn("PanelControl.respond")(function* (
    sessionId: string,
    response: PanelControlResponse,
  ) {
    const client = pending.get(response.requestId);
    if (client?.sessionId === sessionId && client.pending?.requestId === response.requestId) {
      yield* Deferred.succeed(client.pending.result, response);
    }
  });

  const control = Effect.fn("PanelControl.control")(function* (
    threadId: ThreadId,
    command: PanelControlAction,
  ) {
    const result = yield* Deferred.make<PanelControlResponse>();
    const requestId = yield* random.uuidV4();
    const reservation = Effect.gen(function* () {
      const client = [...(clients.get(threadId) ?? [])].at(-1);
      if (!client) return yield* fail("Open this thread in an Ocean web or desktop client first.");
      if (client.pending) return yield* fail("The client is already handling a panel command.");
      client.pending = { requestId, result };
      pending.set(requestId, client);
      return client;
    });
    return yield* Effect.acquireUseRelease(
      reservation,
      (client) =>
        Effect.gen(function* () {
          if (!(yield* Queue.offer(client.queue, { requestId, command }))) {
            return yield* fail("The client is no longer accepting panel commands.");
          }
          const response = yield* Deferred.await(result).pipe(
            Effect.timeoutOrElse({
              duration: "5 seconds",
              orElse: () => Effect.fail(fail("The client did not acknowledge the panel command.")),
            }),
          );
          if (!response.applied)
            return yield* fail(
              "This action is unavailable in the current view. Open this thread in the web or desktop app first, then try again.",
            );
          return response.state;
        }),
      (client) =>
        Effect.sync(() => {
          pending.delete(requestId);
          delete client.pending;
        }),
    );
  });

  return PanelControl.of({ subscribe, respond, control });
});

export const layer = Layer.effect(PanelControl, make).pipe(Layer.provide(NodeCrypto.layer));
