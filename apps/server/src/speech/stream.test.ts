import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import { it } from "@effect/vitest";
import { expect } from "vite-plus/test";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as Socket from "effect/socket/Socket";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import { HttpRouter, HttpServer, HttpServerRequest, HttpServerResponse } from "effect/http";
import {
  CloudSpeechError,
  SpeechStreamEvent,
  DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS,
  type SpeechStreamCommand,
} from "@ocean/contracts";
import * as SecretResolver from "@ocean/secret-provider-core/server/SecretResolver";
import * as ServerSettings from "../serverSettings.ts";
import * as CloudSpeech from "./CloudSpeech.ts";
import type { SpeechService, SpeechStream } from "./SpeechService.ts";
import { runSpeechSocket } from "./stream.ts";
import type * as NetAddress from "effect/net/NetAddress";

const decodeEvent = Schema.decodeUnknownSync(Schema.fromJsonString(SpeechStreamEvent));

function client(
  url: string,
  startCommand: Extract<SpeechStreamCommand, { type: "start" }> = {
    type: "start",
    options: DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS,
  },
) {
  const socket = new WebSocket(url);
  const opened = Promise.withResolvers<void>();
  socket.addEventListener("open", () => {
    socket.send(JSON.stringify(startCommand));
    opened.resolve();
  });
  const events: SpeechStreamEvent[] = [];
  let waiter: ReturnType<typeof Promise.withResolvers<SpeechStreamEvent>> | undefined;
  socket.addEventListener("message", ({ data }) => {
    const event = decodeEvent(data);
    if (waiter) {
      waiter.resolve(event);
      waiter = undefined;
    } else events.push(event);
  });
  socket.addEventListener("error", () => waiter?.reject(new Error("Speech socket failed.")));
  socket.addEventListener("close", () => waiter?.reject(new Error("Speech socket closed.")));
  return {
    socket,
    opened: opened.promise,
    next: () => {
      const event = events.shift();
      if (event) return Promise.resolve(event);
      waiter = Promise.withResolvers<SpeechStreamEvent>();
      return waiter.promise;
    },
  };
}

const withServer = Effect.fn("test.speech.withServer")(function* (
  startStream: SpeechService["Service"]["startStream"],
  run: (url: string) => Promise<void>,
  cloudStartStream?: CloudSpeech.CloudSpeech["Service"]["startStream"],
) {
  const routes = HttpRouter.add(
    "GET",
    "/ws/voice",
    Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;
      const socket = yield* request.upgrade;
      yield* runSpeechSocket(
        socket,
        { startStream },
        cloudStartStream ? { startStream: cloudStartStream } : undefined,
      ).pipe(Effect.scoped);
      return HttpServerResponse.empty();
    }),
  );
  yield* Layer.build(HttpRouter.serve(routes, { disableLogger: true, disableListenLog: true }));
  const server = yield* HttpServer.HttpServer;
  const address = server.address as NetAddress.InetAddress;
  const host = address._tag === "InetAddressV6" ? "[::1]" : "127.0.0.1";
  const url = `ws://${host}:${address.port}/ws/voice`;
  yield* Effect.promise(() => run(url));
});

it.live("acknowledges binary audio and returns the finalized transcript over a real socket", () => {
  const closed = Promise.withResolvers<void>();
  const received: number[] = [];
  const stream: SpeechStream = {
    feed: (bytes) =>
      Effect.sync(() => {
        received.push(
          new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getFloat32(0, true),
        );
        return { revision: received.length, text: { committed: "hello ", tentative: "world" } };
      }),
    finish: Effect.sync(() => {
      expect(received).toEqual([0.25, 0.5]);
      return "hello world";
    }),
  };
  return withServer(
    () => Effect.acquireRelease(Effect.succeed(stream), () => Effect.sync(() => closed.resolve())),
    async (url) => {
      const connection = client(url);
      try {
        expect(await connection.next()).toEqual({ type: "ready" });
        for (const value of [0.25, 0.5]) {
          connection.socket.send(new Float32Array([value]));
          expect(await connection.next()).toMatchObject({
            type: "update",
            text: { tentative: "world" },
          });
        }
        connection.socket.send(JSON.stringify({ type: "finish" }));
        expect(await connection.next()).toEqual({ type: "finished", text: "hello world" });
        await closed.promise;
      } finally {
        connection.socket.close();
      }
    },
  ).pipe(Effect.scoped, Effect.provide(NodeHttpServer.layerTest));
});

it.live("releases in-flight inference after disconnect", () => {
  const feeding = Promise.withResolvers<void>();
  const closed = Promise.withResolvers<void>();
  const stream: SpeechStream = {
    feed: () => Effect.sync(() => feeding.resolve()).pipe(Effect.andThen(Effect.never)),
    finish: Effect.succeed("unexpected"),
  };
  return withServer(
    () => Effect.acquireRelease(Effect.succeed(stream), () => Effect.sync(() => closed.resolve())),
    async (url) => {
      const connection = client(url);
      try {
        await connection.next();
        connection.socket.send(new Float32Array([0.25]));
        await feeding.promise;
        connection.socket.close();
        await closed.promise;
      } finally {
        connection.socket.close();
      }
    },
  ).pipe(Effect.scoped, Effect.provide(NodeHttpServer.layerTest));
});

it.live("processes pipelined audio before the finish command", () => {
  const firstFeed = Promise.withResolvers<void>();
  const releaseFirst = Promise.withResolvers<void>();
  const received: number[] = [];
  const stream: SpeechStream = {
    feed: (bytes) =>
      Effect.promise(async () => {
        const value = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getFloat32(
          0,
          true,
        );
        received.push(value);
        if (received.length === 1) {
          firstFeed.resolve();
          await releaseFirst.promise;
        }
        return { revision: received.length, text: null };
      }),
    finish: Effect.sync(() => {
      expect(received).toEqual([0.25, 0.5]);
      return "done";
    }),
  };
  return withServer(
    () => Effect.succeed(stream),
    async (url) => {
      const connection = client(url);
      try {
        expect(await connection.next()).toEqual({ type: "ready" });
        connection.socket.send(new Float32Array([0.25]));
        await firstFeed.promise;
        connection.socket.send(new Float32Array([0.5]));
        connection.socket.send(JSON.stringify({ type: "finish" }));
        releaseFirst.resolve();
        expect(await connection.next()).toMatchObject({ type: "update", revision: 1 });
        expect(await connection.next()).toMatchObject({ type: "update", revision: 2 });
        expect(await connection.next()).toEqual({ type: "finished", text: "done" });
      } finally {
        connection.socket.close();
      }
    },
  ).pipe(Effect.scoped, Effect.provide(NodeHttpServer.layerTest));
});

it.effect("releases the stream when a started client goes silent", () =>
  Effect.gen(function* () {
    const released = yield* Deferred.make<void>();
    let pulls = 0;
    const socket = Socket.make({
      reader: Effect.succeed({
        pull: Effect.suspend(() =>
          pulls++ === 0
            ? Effect.succeed([
                JSON.stringify({ type: "start", options: DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS }),
              ] as const)
            : Effect.never,
        ),
        upgrade: () => Effect.void,
      }),
      writer: Effect.succeed({ write: () => Effect.void, writeAll: () => Effect.void }),
    });
    const stream: SpeechStream = { feed: () => Effect.never, finish: Effect.never };
    yield* runSpeechSocket(socket, {
      startStream: () =>
        Effect.acquireRelease(Effect.succeed(stream), () => Deferred.succeed(released, undefined)),
    }).pipe(Effect.scoped, Effect.forkChild);

    yield* TestClock.adjust("1 minute");
    expect(yield* Deferred.isDone(released)).toBe(true);
  }),
);

class FakeGeminiSocket implements CloudSpeech.GeminiLiveWebSocketLike {
  readyState = 0;
  private readonly listeners = new Map<string, Array<(event: any) => void>>();
  private readonly onSend: (socket: FakeGeminiSocket, payload: Record<string, unknown>) => void;

  constructor(onSend: (socket: FakeGeminiSocket, payload: Record<string, unknown>) => void) {
    this.onSend = onSend;
    queueMicrotask(() => {
      this.readyState = 1;
      this.emit("open", {});
    });
  }

  addEventListener(type: string, listener: (event: any) => void) {
    const existing = this.listeners.get(type) ?? [];
    existing.push(listener);
    this.listeners.set(type, existing);
  }

  send(data: string) {
    this.onSend(this, JSON.parse(data) as Record<string, unknown>);
  }

  close(code = 1000, reason = "") {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.emit("close", { code, reason });
  }

  emit(type: string, event: unknown) {
    for (const listener of this.listeners.get(type) ?? []) listener(event);
  }

  emitJson(payload: Record<string, unknown>) {
    this.emit("message", { data: JSON.stringify(payload) });
  }
}

it.live("streams live Gemini partial transcripts and finalizes over /ws/voice", () =>
  Effect.gen(function* () {
    let chunkCount = 0;
    const cloud = yield* CloudSpeech.CloudSpeech.pipe(
      Effect.provide(
        CloudSpeech.layer.pipe(
          Layer.provide(FetchHttpClient.layer),
          Layer.provide(ServerSettings.ServerSettingsService.layerTest()),
          Layer.provide(Layer.mock(SecretResolver.SecretResolver)({})),
        ),
      ),
    );
    yield* cloud.setKey("gemini", Redacted.make("test-gemini-key"));
    const fakeGeminiLayer = Layer.succeed(
      CloudSpeech.GeminiLiveWebSocketFactory,
      () =>
        new FakeGeminiSocket((ws, payload) => {
          if ("setup" in payload) {
            ws.emitJson({ setupComplete: {} });
            return;
          }
          const rt = payload.realtimeInput as
            | { audio?: { data: string }; audioStreamEnd?: boolean }
            | undefined;
          if (rt?.audio) {
            chunkCount++;
            if (chunkCount === 1) {
              ws.emitJson({ serverContent: { interimInputTranscription: { text: "hel" } } });
              ws.emitJson({ serverContent: { inputTranscription: { text: "hello " } } });
            }
          }
          if (rt?.audioStreamEnd) {
            ws.emitJson({
              serverContent: { inputTranscription: { text: "world", finished: true } },
            });
          }
        }),
    );

    yield* withServer(
      () => Effect.die("local speech should not run for gemini"),
      async (url) => {
        const connection = client(url, {
          type: "start",
          provider: "gemini",
          options: { ...DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS, speechRemoveFillerWords: false },
        });
        const events: SpeechStreamEvent[] = [];
        try {
          expect(await connection.next()).toEqual({ type: "ready" });
          connection.socket.send(new Float32Array([0.25, 0.5]));
          while (
            events.filter((event) => event.type === "transcript").length < 2 ||
            events.filter((event) => event.type === "update").length < 1
          ) {
            events.push(await connection.next());
          }
          expect(events.filter((event) => event.type === "update")).toEqual([
            { type: "update", revision: 1, text: null },
          ]);
          expect(events.filter((event) => event.type === "transcript")).toEqual([
            { type: "transcript", text: { committed: "", tentative: "hel" } },
            { type: "transcript", text: { committed: "hello ", tentative: "" } },
          ]);
          connection.socket.send(JSON.stringify({ type: "finish" }));
          let finished: SpeechStreamEvent | undefined;
          while (!finished) {
            const next = await connection.next();
            if (next.type === "finished") finished = next;
          }
          expect(finished).toEqual({ type: "finished", text: "hello world" });
        } finally {
          connection.socket.close();
        }
      },
      (provider, options) =>
        cloud.startStream(provider, options).pipe(Effect.provide(fakeGeminiLayer)),
    );
  }).pipe(Effect.scoped, Effect.provide(NodeHttpServer.layerTest)),
);

it.live("forwards CloudSpeechError messages over /ws/voice if Gemini fails mid-stream", () =>
  Effect.gen(function* () {
    let activeSocket: FakeGeminiSocket | undefined;
    const cloud = yield* CloudSpeech.CloudSpeech.pipe(
      Effect.provide(
        CloudSpeech.layer.pipe(
          Layer.provide(FetchHttpClient.layer),
          Layer.provide(ServerSettings.ServerSettingsService.layerTest()),
          Layer.provide(Layer.mock(SecretResolver.SecretResolver)({})),
        ),
      ),
    );
    yield* cloud.setKey("gemini", Redacted.make("test-gemini-key"));
    const fakeGeminiLayer = Layer.succeed(CloudSpeech.GeminiLiveWebSocketFactory, () => {
      activeSocket = new FakeGeminiSocket((ws, payload) => {
        if ("setup" in payload) ws.emitJson({ setupComplete: {} });
      });
      return activeSocket;
    });

    yield* withServer(
      () => Effect.die("local speech should not run"),
      async (url) => {
        const connection = client(url, {
          type: "start",
          provider: "gemini",
          options: DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS,
        });
        try {
          expect(await connection.next()).toEqual({ type: "ready" });
          activeSocket!.close(1011, "RESOURCE_EXHAUSTED");
          expect(await connection.next()).toEqual({
            type: "error",
            message: new CloudSpeechError({ provider: "gemini", reason: "rate-limit" }).message,
          });
        } finally {
          connection.socket.close();
        }
      },
      (provider, options) =>
        cloud.startStream(provider, options).pipe(Effect.provide(fakeGeminiLayer)),
    );
  }).pipe(Effect.scoped, Effect.provide(NodeHttpServer.layerTest)),
);

it.live("holds audio sent before ready behind a pending cloud start, then feeds it in order", () =>
  Effect.gen(function* () {
    const gate = Promise.withResolvers<void>();
    const started = Promise.withResolvers<void>();
    const fed: number[] = [];
    const stream: CloudSpeech.CloudSpeechStream = {
      feed: (bytes) =>
        Effect.sync(() => {
          fed.push(
            new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getFloat32(0, true),
          );
        }),
      finish: Effect.succeed("hello world"),
      updates: Stream.empty,
    };

    yield* withServer(
      () => Effect.die("local speech should not run"),
      async (url) => {
        const connection = client(url, {
          type: "start",
          provider: "gemini",
          options: DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS,
        });
        try {
          // Sent immediately after start, without waiting for "ready".
          await connection.opened;
          connection.socket.send(new Float32Array([0.25]));
          connection.socket.send(new Float32Array([0.5]));
          await started.promise;
          expect(fed).toEqual([]);
          gate.resolve();
          expect(await connection.next()).toEqual({ type: "ready" });
          expect(await connection.next()).toMatchObject({ type: "update", revision: 1 });
          expect(await connection.next()).toMatchObject({ type: "update", revision: 2 });
          expect(fed).toEqual([0.25, 0.5]);
          connection.socket.send(JSON.stringify({ type: "finish" }));
          expect(await connection.next()).toEqual({ type: "finished", text: "hello world" });
        } finally {
          connection.socket.close();
        }
      },
      () =>
        Effect.promise(async () => {
          started.resolve();
          await gate.promise;
          return stream;
        }),
    );
  }).pipe(Effect.scoped, Effect.provide(NodeHttpServer.layerTest)),
);
