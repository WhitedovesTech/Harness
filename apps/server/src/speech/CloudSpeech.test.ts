import { it } from "@effect/vitest";
import {
  DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS,
  SecretProviderId,
  type SpeechStreamText,
} from "@ocean/contracts";
import { AccountError } from "@ocean/contracts/account";
import * as SecretResolver from "@ocean/secret-provider-core/server/SecretResolver";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Stream from "effect/Stream";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import { expect, vi } from "vite-plus/test";
import * as ServerSettings from "../serverSettings.ts";
import * as CloudSpeech from "./CloudSpeech.ts";
import { Account } from "../account/Account.ts";

// Control never hands out its operator key; each Live connection gets a fresh token from it.
const controlAccount = (minted: string[]) =>
  Layer.mock(Account)({
    geminiLiveAvailable: Effect.succeed(true),
    geminiLiveToken: Effect.sync(() => {
      const token = `auth_tokens/control-${minted.length + 1}`;
      minted.push(token);
      return { token, expiresAt: "2030-01-01T00:00:00.000Z" };
    }),
  });
const speechWithControl = CloudSpeech.layer.pipe(Layer.provide(controlAccount([])));

it.effect.each(["openai", "xai"] as const)("sends only to %s using its own saved key", (provider) =>
  Effect.gen(function* () {
    const reference = {
      provider: SecretProviderId.make("work"),
      reference: "op://Work/Voice/key",
    };
    let resolved: string | undefined;
    let cached: string | undefined;
    const read = vi.fn(() => Effect.sync(() => [(cached ??= resolved)]));
    const upstream = vi.fn<typeof fetch>(async () => Response.json({ text: "hello" }));
    const service = yield* CloudSpeech.CloudSpeech.pipe(
      Effect.provide(
        speechWithControl.pipe(
          Layer.provide(FetchHttpClient.layer),
          Layer.provide(ServerSettings.ServerSettingsService.layerTest()),
          Layer.provide(
            Layer.mock(SecretResolver.SecretResolver)({
              read,
              label: () => Effect.succeed("Work"),
              invalidate: () =>
                Effect.sync(() => {
                  cached = undefined;
                }),
            }),
          ),
        ),
      ),
    );
    // A full dictionary plus a hint still stays within xAI's 100-term limit.
    const words = Array.from({ length: 99 }, (_, index) => `word${index}`);
    const transcribe = (pcm = new Uint8Array(new Float32Array([0, 0.5]).buffer)) =>
      service
        .transcribe(provider, pcm, {
          ...DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS,
          speechLanguage: "en",
          speechCustomWords: ["Ocean", ...words].map((term) => ({ term, aliases: [] })),
          speechHints: ["Server"],
        })
        .pipe(Effect.provideService(FetchHttpClient.Fetch, upstream));
    yield* service.setKey(provider === "openai" ? "xai" : "openai", Redacted.make("other"));
    expect((yield* Effect.flip(transcribe()))._tag).toBe("CloudSpeechError");
    yield* service.setKey(provider, Redacted.make("chosen"));
    expect(yield* service.configured).toEqual({
      openai: true,
      xai: true,
      gemini: true,
      geminiBuiltIn: true,
      openrouter: false,
    });
    yield* Effect.flip(transcribe(new Uint8Array(3)));
    expect(upstream).not.toHaveBeenCalled();
    expect(yield* transcribe()).toBe("hello");
    const [url, init] = upstream.mock.calls[0]!;
    expect(String(url)).toBe(
      {
        openai: "https://api.openai.com/v1/audio/transcriptions",
        xai: "https://api.x.ai/v1/stt",
      }[provider],
    );
    expect(init?.redirect).toBe("error");
    expect(new Headers(init?.headers).get("authorization")).toBe("Bearer chosen");
    const form = init?.body as FormData;
    expect(form.get("model")).toBe(
      provider === "openai" ? "gpt-transcribe" : "grok-voice-transcribe-2.0",
    );
    expect(form.getAll(provider === "openai" ? "keywords[]" : "keyterm")).toEqual([
      "Server",
      "Ocean",
      ...words.slice(0, 98),
    ]);
    expect(form.get(provider === "openai" ? "languages[]" : "language")).toBe("en");
    expect([...form.keys()].at(-1)).toBe("file");
    const wav = new DataView(yield* Effect.promise(() => (form.get("file") as Blob).arrayBuffer()));
    expect(wav.getUint32(24, true)).toBe(16_000);
    expect(wav.getInt16(46, true)).toBe(16384);
    upstream.mockResolvedValueOnce(new Response("sensitive upstream diagnostic", { status: 401 }));
    expect(yield* Effect.flip(transcribe())).toMatchObject({ provider, reason: "rejected-key" });
    yield* service.setKey(provider, null);
    expect((yield* service.configured)[provider]).toBe(false);
    yield* Effect.flip(transcribe());
    expect(upstream).toHaveBeenCalledTimes(2);
    yield* service.setKey(provider, reference);
    expect((yield* service.configured)[provider]).toBe(true);
    expect(read).not.toHaveBeenCalled();
    resolved = "resolved-fixture";
    expect(yield* transcribe()).toBe("hello");
    expect(read).toHaveBeenCalledWith([reference]);
    expect(new Headers(upstream.mock.calls[2]?.[1]?.headers).get("authorization")).toBe(
      "Bearer resolved-fixture",
    );
    resolved = undefined;
    expect(yield* Effect.flip(transcribe())).toMatchObject({
      provider,
      reason: "unreadable-key",
    });
    expect(upstream).toHaveBeenCalledTimes(3);
  }),
);

it.effect("uploads to OpenRouter only for a listed exact model, as zero-retention JSON WAV", () =>
  Effect.gen(function* () {
    const upstream = vi.fn<typeof fetch>(async (input) =>
      new URL(String(input)).pathname.endsWith("/models")
        ? Response.json({ data: [{ id: "acme/transcribe-1" }, { id: "acme/transcribe-2" }] })
        : Response.json({ text: "hello" }),
    );
    const service = yield* CloudSpeech.CloudSpeech.pipe(
      Effect.provide(
        speechWithControl.pipe(
          Layer.provide(FetchHttpClient.layer),
          Layer.provide(ServerSettings.ServerSettingsService.layerTest()),
          Layer.provide(Layer.mock(SecretResolver.SecretResolver)({})),
        ),
      ),
    );
    const uploads = () =>
      upstream.mock.calls.filter(([url]) => String(url).endsWith("/audio/transcriptions"));
    const transcribe = (model: string | undefined) =>
      service
        .transcribe(
          "openrouter",
          new Uint8Array(new Float32Array([0, 0.5]).buffer),
          { ...DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS, speechLanguage: "en" },
          model,
        )
        .pipe(Effect.provideService(FetchHttpClient.Fetch, upstream));
    yield* service.setKey("openrouter", Redacted.make("router-key"));
    expect(yield* Effect.flip(transcribe(undefined))).toMatchObject({ provider: "openrouter" });
    upstream.mockResolvedValueOnce(new Response(null, { status: 503 }));
    expect(yield* Effect.flip(transcribe("acme/transcribe-2"))).toMatchObject({
      reason: "unavailable",
    });
    expect(yield* Effect.flip(transcribe("acme/delisted"))).toMatchObject({
      provider: "openrouter",
    });
    expect(uploads()).toEqual([]);
    expect(yield* transcribe("acme/transcribe-2")).toBe("hello");
    const [[url, init]] = uploads() as [[URL, RequestInit]];
    expect(new URL(String(upstream.mock.calls[0]![0])).searchParams.get("zdr")).toBe("true");
    expect(String(url)).toBe("https://openrouter.ai/api/v1/audio/transcriptions");
    expect(init.redirect).toBe("error");
    const headers = new Headers(init.headers);
    expect(headers.get("authorization")).toBe("Bearer router-key");
    expect(headers.get("content-type")).toContain("application/json");
    const body = JSON.parse(yield* Effect.promise(() => new Response(init.body).text())) as {
      model: string;
      models?: unknown;
      provider: { zdr: boolean };
      input_audio: { format: string; data: string };
    };
    expect(body).toMatchObject({
      model: "acme/transcribe-2",
      provider: { zdr: true },
      input_audio: { format: "wav" },
    });
    expect(body.models).toBeUndefined();
    const wav = Buffer.from(body.input_audio.data, "base64");
    expect(wav.toString("ascii", 0, 4)).toBe("RIFF");
    expect(wav.readInt16LE(46)).toBe(16384);
  }),
);

it.effect("removing a key while a catalog read is pending prevents the upload", () =>
  Effect.gen(function* () {
    const service = yield* CloudSpeech.CloudSpeech.pipe(
      Effect.provide(
        speechWithControl.pipe(
          Layer.provide(FetchHttpClient.layer),
          Layer.provide(ServerSettings.ServerSettingsService.layerTest()),
          Layer.provide(Layer.mock(SecretResolver.SecretResolver)({})),
        ),
      ),
    );
    const catalogStarted = Promise.withResolvers<void>();
    const catalog = Promise.withResolvers<Response>();
    const uploads: string[] = [];
    const upstream: typeof fetch = async (input) => {
      if (new URL(String(input)).pathname.endsWith("/models")) {
        catalogStarted.resolve();
        return catalog.promise;
      }
      uploads.push(String(input));
      return Response.json({ text: "unexpected" });
    };
    yield* service.setKey("openrouter", Redacted.make("old-key"));
    const job = yield* service
      .transcribe(
        "openrouter",
        new Uint8Array(4),
        DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS,
        "acme/voice",
      )
      .pipe(Effect.provideService(FetchHttpClient.Fetch, upstream), Effect.forkChild);
    yield* Effect.promise(() => catalogStarted.promise);
    yield* service.setKey("openrouter", null);
    catalog.resolve(Response.json({ data: [{ id: "acme/voice" }] }));
    const exit = yield* Fiber.await(job);
    expect(uploads).toEqual([]);
    expect(exit._tag).toBe("Failure");
  }),
);

class MockGeminiWebSocket implements CloudSpeech.GeminiLiveWebSocketLike {
  readyState = 0;
  readonly url: string;
  private readonly onSend?:
    | ((socket: MockGeminiWebSocket, payload: Record<string, unknown>) => void)
    | undefined;
  readonly sent: Array<Record<string, unknown>> = [];
  private readonly listeners = new Map<string, Array<(event: any) => void>>();

  constructor(
    url: string,
    onSend?: (socket: MockGeminiWebSocket, payload: Record<string, unknown>) => void,
  ) {
    this.url = url;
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
    const payload = JSON.parse(data) as Record<string, unknown>;
    this.sent.push(payload);
    this.onSend?.(this, payload);
  }

  close(code = 1000, reason = "") {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.emit("close", { code, reason });
  }

  emit(type: string, event: unknown) {
    for (const listener of this.listeners.get(type) ?? []) {
      listener(event);
    }
  }

  emitJson(payload: Record<string, unknown>) {
    this.emit("message", { data: JSON.stringify(payload) });
  }
}

it.effect(
  "opens Control-managed Gemini sessions with a fresh single-use token until a user key replaces it",
  () =>
    Effect.gen(function* () {
      const urls: string[] = [];
      const minted: string[] = [];
      const service = yield* CloudSpeech.CloudSpeech.pipe(
        Effect.provide(
          CloudSpeech.layer.pipe(
            Layer.provide(controlAccount(minted)),
            Layer.provide(FetchHttpClient.layer),
            Layer.provide(ServerSettings.ServerSettingsService.layerTest()),
            Layer.provide(Layer.mock(SecretResolver.SecretResolver)({})),
          ),
        ),
      );
      const factory = Layer.succeed(CloudSpeech.GeminiLiveWebSocketFactory, (url: string) => {
        urls.push(url);
        return new MockGeminiWebSocket(url, (socket, payload) => {
          if ("setup" in payload) socket.emitJson({ setupComplete: {} });
          if ((payload.realtimeInput as { audioStreamEnd?: boolean } | undefined)?.audioStreamEnd)
            socket.emitJson({
              serverContent: { inputTranscription: { text: "hello", finished: true } },
            });
        });
      });
      const transcribe = () =>
        service
          .transcribe(
            "gemini",
            new Uint8Array(new Float32Array([0, 0.5]).buffer),
            DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS,
          )
          .pipe(Effect.provide(factory));
      expect(yield* service.configured).toMatchObject({ gemini: true, geminiBuiltIn: true });
      yield* transcribe();
      yield* service.setKey("gemini", Redacted.make("user-key"));
      expect(yield* service.configured).toMatchObject({ gemini: true, geminiBuiltIn: false });
      yield* transcribe();
      yield* service.setKey("gemini", null);
      expect(yield* service.configured).toMatchObject({ gemini: true, geminiBuiltIn: true });
      yield* transcribe();
      expect(minted).toEqual(["auth_tokens/control-1", "auth_tokens/control-2"]);
      const parsed = urls.map((url) => new URL(url));
      expect(parsed.map((url) => url.searchParams.get("access_token"))).toEqual([
        "auth_tokens/control-1",
        null,
        "auth_tokens/control-2",
      ]);
      expect(parsed.map((url) => url.searchParams.get("key"))).toEqual([null, "user-key", null]);
      expect(parsed[0]!.pathname).toContain(
        "v1alpha.GenerativeService.BidiGenerateContentConstrained",
      );
      expect(parsed[1]!.pathname).toContain("v1beta.GenerativeService.BidiGenerateContent");
    }),
);

it.effect("maps a rate-limited Control token request to a rate-limit error", () =>
  Effect.gen(function* () {
    const limited = CloudSpeech.layer.pipe(
      Layer.provide(
        Layer.mock(Account)({
          geminiLiveAvailable: Effect.succeed(true),
          geminiLiveToken: Effect.fail(new AccountError({ code: "rate_limited" })),
        }),
      ),
      Layer.provide(FetchHttpClient.layer),
      Layer.provide(ServerSettings.ServerSettingsService.layerTest()),
      Layer.provide(Layer.mock(SecretResolver.SecretResolver)({})),
    );
    const service = yield* CloudSpeech.CloudSpeech.pipe(Effect.provide(limited));
    const failure = yield* Effect.flip(
      service.transcribe(
        "gemini",
        new Uint8Array(new Float32Array([0, 0.5]).buffer),
        DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS,
      ),
    );
    expect(failure).toMatchObject({ provider: "gemini", reason: "rate-limit" });
  }),
);

it.effect(
  "streams PCM16 to Gemini Transcribe Live 1 with a personal key and no Control account",
  () =>
    Effect.gen(function* () {
      const sockets: MockGeminiWebSocket[] = [];
      const service = yield* CloudSpeech.CloudSpeech.pipe(
        Effect.provide(
          CloudSpeech.layer.pipe(
            Layer.provide(FetchHttpClient.layer),
            Layer.provide(ServerSettings.ServerSettingsService.layerTest()),
            Layer.provide(Layer.mock(SecretResolver.SecretResolver)({})),
          ),
        ),
      );
      expect(yield* service.configured).toMatchObject({ gemini: false, geminiBuiltIn: false });
      yield* service.setKey("gemini", Redacted.make("gem-key-123"));
      expect(yield* service.configured).toMatchObject({ gemini: true, geminiBuiltIn: false });

      const smartFactory = Layer.succeed(CloudSpeech.GeminiLiveWebSocketFactory, (url: string) => {
        const socket = new MockGeminiWebSocket(url, (ws, payload) => {
          if ("setup" in payload) {
            ws.emitJson({ setupComplete: {} });
            return;
          }
          const rt = payload.realtimeInput as { audioStreamEnd?: boolean } | undefined;
          if (rt?.audioStreamEnd) {
            ws.emitJson({
              serverContent: { interimInputTranscription: { text: "ocean" } },
            });
            ws.emitJson({
              serverContent: { inputTranscription: { text: "Hello ocean" } },
            });
            ws.emitJson({
              serverContent: { inputTranscription: { text: "Hello ocean world", finished: true } },
            });
          }
        });
        sockets.push(socket);
        return socket;
      });

      const smartResult = yield* service
        .transcribe("gemini", new Uint8Array(new Float32Array([0, 0.5]).buffer), {
          ...DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS,
          speechLanguage: "en",
          speechCustomWords: [{ term: "Ocean", aliases: ["ocean"] }],
          speechHints: ["Server"],
        })
        .pipe(Effect.provide(smartFactory));

      expect(smartResult).toBe("Hello Ocean world");
      expect(sockets[0]!.url).toBe(
        "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent?key=gem-key-123",
      );
      expect(sockets[0]!.sent[0]).toEqual({
        setup: {
          model: "models/gemini-transcribe-live-1",
          generationConfig: { responseModalities: ["TEXT"] },
          inputAudioTranscription: {
            mode: "SMART",
            languageCodes: ["en"],
            customVocabulary: ["Server", "Ocean"],
          },
        },
      });
      const audioMsg = sockets[0]!.sent[1] as {
        realtimeInput: { audio: { mimeType: string; data: string } };
      };
      expect(audioMsg.realtimeInput.audio.mimeType).toBe("audio/pcm;rate=16000");
      expect(Buffer.from(audioMsg.realtimeInput.audio.data, "base64").readInt16LE(2)).toBe(16384);
      expect(sockets[0]!.sent[2]).toEqual({ realtimeInput: { audioStreamEnd: true } });

      // VERBATIM mode appends segments when filler removal is off.
      const verbatimFactory = Layer.succeed(
        CloudSpeech.GeminiLiveWebSocketFactory,
        (url: string) => {
          const socket = new MockGeminiWebSocket(url, (ws, payload) => {
            if ("setup" in payload) {
              ws.emitJson({ setupComplete: {} });
              return;
            }
            const rt = payload.realtimeInput as { audioStreamEnd?: boolean } | undefined;
            if (rt?.audioStreamEnd) {
              ws.emitJson({
                serverContent: { inputTranscription: { text: "Hello " } },
              });
              ws.emitJson({
                serverContent: { inputTranscription: { text: "um world" }, turnComplete: true },
              });
            }
          });
          sockets.push(socket);
          return socket;
        },
      );

      const verbatimResult = yield* service
        .transcribe("gemini", new Uint8Array(new Float32Array([0, 0.5]).buffer), {
          ...DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS,
          speechRemoveFillerWords: false,
        })
        .pipe(Effect.provide(verbatimFactory));
      expect(verbatimResult).toBe("Hello um world");
      expect(sockets[1]!.sent[0]).toEqual({
        setup: {
          model: "models/gemini-transcribe-live-1",
          generationConfig: { responseModalities: ["TEXT"] },
          inputAudioTranscription: { mode: "VERBATIM" },
        },
      });
    }),
);

it.effect("retries Gemini setup with minimal config on 1007 and maps auth/rate-limit closes", () =>
  Effect.gen(function* () {
    const service = yield* CloudSpeech.CloudSpeech.pipe(
      Effect.provide(
        speechWithControl.pipe(
          Layer.provide(FetchHttpClient.layer),
          Layer.provide(ServerSettings.ServerSettingsService.layerTest()),
          Layer.provide(Layer.mock(SecretResolver.SecretResolver)({})),
        ),
      ),
    );
    yield* service.setKey("gemini", Redacted.make("gem-key"));

    let attempt = 0;
    const retrySockets: MockGeminiWebSocket[] = [];
    const retryFactory = Layer.succeed(CloudSpeech.GeminiLiveWebSocketFactory, (url: string) => {
      attempt++;
      const socket = new MockGeminiWebSocket(url, (ws, payload) => {
        if ("setup" in payload) {
          if (attempt === 1) {
            ws.close(1007, "Unsupported field");
          } else {
            ws.emitJson({ setupComplete: {} });
          }
          return;
        }
        const rt = payload.realtimeInput as { audioStreamEnd?: boolean } | undefined;
        if (rt?.audioStreamEnd) {
          ws.emitJson({
            serverContent: { inputTranscription: { text: "retried ok" }, turnComplete: true },
          });
        }
      });
      retrySockets.push(socket);
      return socket;
    });

    const text = yield* service
      .transcribe(
        "gemini",
        new Uint8Array(new Float32Array([0, 0.5]).buffer),
        DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS,
      )
      .pipe(Effect.provide(retryFactory));
    expect(text).toBe("retried ok");
    expect(retrySockets).toHaveLength(2);
    expect(retrySockets[1]!.sent[0]).toEqual({
      setup: {
        model: "models/gemini-transcribe-live-1",
        generationConfig: { responseModalities: ["TEXT"] },
        inputAudioTranscription: {},
      },
    });

    const badKeyFactory = Layer.succeed(
      CloudSpeech.GeminiLiveWebSocketFactory,
      (url: string) =>
        new MockGeminiWebSocket(url, (ws) => {
          ws.close(1008, "API key not valid");
        }),
    );
    expect(
      yield* Effect.flip(
        service
          .transcribe(
            "gemini",
            new Uint8Array(new Float32Array([0, 0.5]).buffer),
            DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS,
          )
          .pipe(Effect.provide(badKeyFactory)),
      ),
    ).toMatchObject({ provider: "gemini", reason: "rejected-key" });

    const rateLimitFactory = Layer.succeed(
      CloudSpeech.GeminiLiveWebSocketFactory,
      (url: string) =>
        new MockGeminiWebSocket(url, (ws) => {
          ws.close(1011, "RESOURCE_EXHAUSTED: quota exceeded");
        }),
    );
    expect(
      yield* Effect.flip(
        service
          .transcribe(
            "gemini",
            new Uint8Array(new Float32Array([0, 0.5]).buffer),
            DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS,
          )
          .pipe(Effect.provide(rateLimitFactory)),
      ),
    ).toMatchObject({ provider: "gemini", reason: "rate-limit" });
  }),
);

it.effect("streams live Gemini partial and finalized transcripts and preserves earlier turns", () =>
  Effect.gen(function* () {
    const sockets: MockGeminiWebSocket[] = [];
    const service = yield* CloudSpeech.CloudSpeech.pipe(
      Effect.provide(
        speechWithControl.pipe(
          Layer.provide(FetchHttpClient.layer),
          Layer.provide(ServerSettings.ServerSettingsService.layerTest()),
          Layer.provide(Layer.mock(SecretResolver.SecretResolver)({})),
        ),
      ),
    );
    const factory = Layer.succeed(CloudSpeech.GeminiLiveWebSocketFactory, (url: string) => {
      let audioCount = 0;
      const socket = new MockGeminiWebSocket(url, (ws, payload) => {
        if ("setup" in payload) {
          ws.emitJson({ setupComplete: {} });
          return;
        }
        const rt = payload.realtimeInput as
          | { audio?: { data: string }; audioStreamEnd?: boolean }
          | undefined;
        if (rt?.audio) {
          audioCount++;
          if (audioCount === 1) {
            ws.emitJson({ serverContent: { interimInputTranscription: { text: "hel" } } });
            ws.emitJson({ serverContent: { interimInputTranscription: { text: "hello oc" } } });
            ws.emitJson({
              serverContent: { inputTranscription: { text: "Hello ocean." }, turnComplete: true },
            });
          } else if (audioCount === 2) {
            ws.emitJson({ serverContent: { interimInputTranscription: { text: "next" } } });
          }
        }
        if (rt?.audioStreamEnd) {
          ws.emitJson({
            serverContent: {
              inputTranscription: { text: "Next sentence.", finished: true },
            },
          });
        }
      });
      sockets.push(socket);
      return socket;
    });

    const updates: SpeechStreamText[] = [];
    const finalText = yield* Effect.scoped(
      Effect.gen(function* () {
        const stream = yield* service.startStream("gemini", {
          ...DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS,
          speechLanguage: "en",
          speechCustomWords: [{ term: "Ocean", aliases: ["ocean"] }],
        });
        const collector = yield* stream.updates.pipe(
          Stream.runForEach((text) =>
            Effect.sync(() => {
              updates.push(text);
            }),
          ),
          Effect.forkScoped,
        );
        yield* stream.feed(new Uint8Array(new Float32Array([0, 0.25]).buffer));
        yield* stream.feed(new Uint8Array(new Float32Array([0.5, 0.25]).buffer));
        const text = yield* stream.finish;
        yield* Fiber.await(collector);
        return text;
      }),
    ).pipe(Effect.provide(factory));

    const liveUrl = new URL(sockets[0]!.url);
    expect(liveUrl.searchParams.get("key")).toBeNull();
    expect(liveUrl.searchParams.get("access_token")).toMatch(/^auth_tokens\/control-\d+$/);
    expect(liveUrl.pathname).toContain("BidiGenerateContentConstrained");
    expect(updates).toEqual([
      { committed: "", tentative: "hel" },
      { committed: "", tentative: "hello oc" },
      { committed: "Hello Ocean.", tentative: "" },
      { committed: "Hello Ocean.", tentative: " next" },
      { committed: "Hello Ocean. Next sentence.", tentative: "" },
    ]);
    expect(finalText).toBe("Hello Ocean. Next sentence.");
  }),
);
