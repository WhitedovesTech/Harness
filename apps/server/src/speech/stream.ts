import {
  AuthOrchestrationOperateScope,
  CloudSpeechError,
  SPEECH_STREAM_PATH,
  SPEECH_STREAM_MAX_CHUNK_BYTES,
  SpeechStreamCommand,
  SPEECH_MAX_OPTIONS_BYTES,
  type SpeechStreamEvent,
} from "@ocean/contracts";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import * as Socket from "effect/socket/Socket";
import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as CloudSpeech from "./CloudSpeech.ts";
import * as SpeechService from "./SpeechService.ts";

// A recording client streams audio continuously; behind a proxy a vanished
// client never closes the server side, so silence is the only sign it is gone.
const SPEECH_SOCKET_IDLE_TIMEOUT = "15 seconds";

const decodeCommand = Schema.decodeUnknownEffect(Schema.fromJsonString(SpeechStreamCommand));
const encodeStreamEvent = (event: SpeechStreamEvent) => JSON.stringify(event);
const isCloudSpeechError = Schema.is(CloudSpeechError);

/** One socket owns one stream. Audio is processed and acknowledged in arrival order. */
export const runSpeechSocket = Effect.fn("speech.runSocket")(function* (
  socket: Socket.Socket,
  speech: Pick<SpeechService.SpeechService["Service"], "startStream">,
  cloud?: Pick<CloudSpeech.CloudSpeech["Service"], "startStream">,
) {
  const scope = yield* Scope.Scope;
  const writer = yield* socket.writer;
  const writeLock = yield* Semaphore.make(1);
  const endedSignal = yield* Deferred.make<void>();
  let stream: SpeechService.SpeechStream | CloudSpeech.CloudSpeechStream | undefined;
  let isCloudStream = false;
  let cloudRevision = 0;
  let updatesFiber: Fiber.Fiber<void, unknown> | undefined;
  let ended = false;
  const send = (event: SpeechStreamEvent) =>
    writeLock.withPermits(1)(ended ? Effect.void : writer.write(encodeStreamEvent(event)));
  const fail = Effect.fn("speech.failSocket")(function* (message: string) {
    yield* writeLock.withPermits(1)(
      Effect.gen(function* () {
        if (ended) return;
        ended = true;
        yield* writer.write(encodeStreamEvent({ type: "error", message })).pipe(Effect.ignore);
        yield* writer.write(new Socket.CloseEvent(1008, "Speech stream ended")).pipe(Effect.ignore);
      }),
    );
    yield* Deferred.succeed(endedSignal, undefined);
  });
  const receive = (data: string | Uint8Array) => {
    if (ended) return Effect.void;
    return Effect.gen(function* () {
      if (typeof data === "string") {
        if (new TextEncoder().encode(data).byteLength > SPEECH_MAX_OPTIONS_BYTES)
          return yield* fail("Invalid speech stream command.");
        const command = yield* decodeCommand(data);
        if (command.type === "start") {
          if (stream) return yield* fail("Speech stream already started.");
          if (command.provider) {
            if (!cloud) return yield* fail("Live cloud transcription is unavailable.");
            const cloudStream = yield* cloud
              .startStream(command.provider, command.options)
              .pipe(Scope.provide(scope));
            stream = cloudStream;
            isCloudStream = true;
            updatesFiber = yield* cloudStream.updates.pipe(
              Stream.runForEach((text) => send({ type: "transcript", text })),
              Effect.catch((cause) =>
                Effect.logError("live cloud transcription stream failed", { cause }).pipe(
                  Effect.andThen(
                    fail(
                      isCloudSpeechError(cause)
                        ? cause.message
                        : "Live transcription failed. Please try recording again.",
                    ),
                  ),
                ),
              ),
              Effect.forkScoped,
            );
          } else {
            stream = yield* speech.startStream(command.options).pipe(Scope.provide(scope));
          }
          yield* send({ type: "ready" });
          return;
        }
        if (!stream) return yield* fail("Start speech transcription before finishing.");
        const text = yield* stream.finish;
        if (updatesFiber) yield* Fiber.await(updatesFiber).pipe(Effect.ignore);
        yield* writeLock.withPermits(1)(
          Effect.gen(function* () {
            if (ended) return;
            ended = true;
            yield* writer.write(encodeStreamEvent({ type: "finished", text }));
            yield* writer.write(new Socket.CloseEvent(1000));
          }),
        );
        yield* Deferred.succeed(endedSignal, undefined);
      } else {
        if (data.byteLength > SPEECH_STREAM_MAX_CHUNK_BYTES)
          return yield* fail("Speech audio chunk is too large.");
        if (!stream) return yield* fail("Start speech transcription before sending audio.");
        if (isCloudStream) {
          yield* (stream as CloudSpeech.CloudSpeechStream).feed(data);
          cloudRevision++;
          yield* send({ type: "update", revision: cloudRevision, text: null });
        } else {
          const update = yield* (stream as SpeechService.SpeechStream).feed(data);
          yield* send({ type: "update", ...update });
        }
      }
    }).pipe(
      Effect.catch((cause) =>
        Effect.logError("live transcription operation failed", { cause }).pipe(
          Effect.andThen(
            fail(
              isCloudSpeechError(cause)
                ? cause.message
                : "Live transcription failed. Please try recording again.",
            ),
          ),
        ),
      ),
    );
  };
  const reader = yield* socket.reader;
  // Silence only counts while every received frame has been answered.
  let unanswered = 0;
  const activity = yield* Queue.sliding<void>(1);
  const idle = Effect.gen(function* () {
    while (true) {
      const heard = yield* Queue.take(activity).pipe(
        Effect.timeoutOption(SPEECH_SOCKET_IDLE_TIMEOUT),
      );
      if (Option.isNone(heard) && unanswered === 0) return;
    }
  });
  const read = Effect.gen(function* () {
    const pending = yield* Queue.bounded<string | Uint8Array>(2);
    yield* Effect.forever(
      Queue.take(pending).pipe(
        Effect.flatMap(receive),
        Effect.andThen(() => {
          unanswered--;
          return Queue.offer(activity, undefined);
        }),
      ),
    ).pipe(Effect.forkScoped);
    while (true) {
      const frames = yield* reader.pull;
      unanswered += frames.length;
      yield* Queue.offer(activity, undefined);
      yield* Effect.forEach(frames, (frame) => Queue.offer(pending, frame), {
        discard: true,
      });
    }
  });
  yield* Effect.raceFirst(read, Effect.raceFirst(idle, Deferred.await(endedSignal))).pipe(
    Effect.timeoutOrElse({
      duration: "10 minutes",
      // The socket read loop is already interrupted here; its writer can no longer send.
      orElse: () => Effect.void,
    }),
    Effect.ignore,
  );
});

export const speechStreamRouteLayer = Layer.unwrap(
  Effect.gen(function* () {
    const auth = yield* EnvironmentAuth.EnvironmentAuth;
    const speech = yield* SpeechService.SpeechService;
    const cloud = yield* CloudSpeech.CloudSpeech;
    return HttpRouter.add(
      "GET",
      SPEECH_STREAM_PATH,
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest;
        const session = yield* auth
          .authenticateWebSocketUpgrade(request, "media")
          .pipe(Effect.result);
        if (session._tag === "Failure") return HttpServerResponse.empty({ status: 401 });
        if (!session.success.scopes.includes(AuthOrchestrationOperateScope))
          return HttpServerResponse.empty({ status: 403 });
        const socket = yield* request.upgrade;
        yield* runSpeechSocket(socket, speech, cloud).pipe(Effect.scoped);
        return HttpServerResponse.empty();
      }),
    );
  }),
);
