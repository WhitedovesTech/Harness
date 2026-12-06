import {
  CloudSpeechApiKey,
  CloudSpeechError,
  CloudSpeechModel,
  CloudSpeechModelId,
  SettingsSecretValue,
  isSecretReference,
  type SecretReference,
  type ServerSettingsError,
  type CloudSpeechKeys,
  type CloudSpeechProvider,
  EnvironmentSpeechTranscriptionResult,
  type SpeechTranscriptionOptions,
} from "@ocean/contracts";
import * as SecretResolver from "@ocean/secret-provider-core/server/SecretResolver";
import { cloudSpeechLanguages, effectiveSpeechLanguage } from "@ocean/shared/speech";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import { FetchHttpClient, HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";
import * as ServerSettings from "../serverSettings.ts";
import { requireSettingsSecret } from "../secrets/settingsSecretValue.ts";
import { BUNDLED_GEMINI_SPEECH_KEY } from "./bundledSpeechKeys.ts";
import { applySpeechAliases, speechRecognitionWords } from "./customWords.ts";
import { removeSpeechFillerWords } from "./fillerWords.ts";
import { decodeSpeechPcm, SpeechInvalidAudioError } from "./SpeechService.ts";

const endpoints = {
  openai: { url: "https://api.openai.com/v1/audio/transcriptions", model: "gpt-transcribe" },
  xai: { url: "https://api.x.ai/v1/stt", model: "grok-voice-transcribe-2.0" },
  openrouter: { url: "https://openrouter.ai/api/v1/audio/transcriptions" },
};
const OPENROUTER_CATALOG_URL =
  "https://openrouter.ai/api/v1/models?output_modalities=transcription&zdr=true";
const GEMINI_LIVE_MODEL = "models/gemini-3.5-transcribe-live";
const GEMINI_LIVE_WS_URL =
  "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent";
const GEMINI_PCM_CHUNK_BYTES = 16_000;
const GEMINI_POST_END_SETTLE_MS = 1_500;
const GEMINI_POST_END_MAX_MS = 10_000;

export interface GeminiLiveWebSocketLike {
  readonly readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  addEventListener(type: "open", listener: () => void): void;
  addEventListener(type: "message", listener: (event: { readonly data: unknown }) => void): void;
  addEventListener(type: "error", listener: (event: unknown) => void): void;
  addEventListener(
    type: "close",
    listener: (event: { readonly code: number; readonly reason?: string }) => void,
  ): void;
}

export class GeminiLiveWebSocketFactory extends Context.Service<
  GeminiLiveWebSocketFactory,
  (url: string) => GeminiLiveWebSocketLike
>()("ocean/speech/CloudSpeech/GeminiLiveWebSocketFactory") {}
const isApiKey = Schema.is(CloudSpeechApiKey);
const isModelId = Schema.is(CloudSpeechModelId);
const sameCredential = Schema.toEquivalence(SettingsSecretValue);
const OpenRouterCatalog = Schema.Struct({
  data: Schema.Array(Schema.Struct({ id: Schema.String, name: Schema.optionalKey(Schema.String) })),
});

function wave(samples: Float32Array) {
  const buffer = new ArrayBuffer(44 + samples.length * 2);
  const view = new DataView(buffer);
  const tag = (at: number, value: string) =>
    new Uint8Array(buffer, at, 4).set(new TextEncoder().encode(value));
  tag(0, "RIFF");
  view.setUint32(4, buffer.byteLength - 8, true);
  tag(8, "WAVE");
  tag(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, 16_000, true);
  view.setUint32(28, 32_000, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  tag(36, "data");
  view.setUint32(40, buffer.byteLength - 44, true);
  for (let index = 0; index < samples.length; index++) {
    const sample = samples[index]!;
    view.setInt16(44 + index * 2, Math.round(sample * (sample < 0 ? 32768 : 32767)), true);
  }
  return buffer;
}

function audioBody(
  provider: "openai" | "xai",
  audio: ArrayBuffer,
  language: string,
  options: SpeechTranscriptionOptions,
) {
  const form = new FormData();
  form.set("model", endpoints[provider].model);
  if (language !== "auto") form.set(provider === "openai" ? "languages[]" : "language", language);
  for (const term of speechRecognitionWords(
    options.speechHints,
    options.speechCustomWords.map(({ term }) => term),
  )) {
    if (provider === "openai" && /[<>\r\n]/.test(term)) continue;
    form.append(provider === "openai" ? "keywords[]" : "keyterm", term);
  }
  if (provider === "xai") {
    if (language !== "auto") form.set("format", "true");
    form.set(
      "filler_words",
      String(!options.speechRemoveFillerWords || Boolean(options.speechCorrectionWord)),
    );
    if (!options.speechSilenceFiltering) form.set("vad_threshold", "0");
  }
  // xAI ignores options that follow the file part.
  form.set("file", new Blob([audio], { type: "audio/wav" }), "dictation.wav");
  return HttpClientRequest.bodyFormData(form);
}

function openRouterBody(model: string, audio: ArrayBuffer, language: string) {
  return HttpClientRequest.bodyJsonUnsafe({
    model,
    input_audio: { data: Buffer.from(audio).toString("base64"), format: "wav" },
    ...(language !== "auto" ? { language } : {}),
    provider: { zdr: true },
  });
}

function pcm16(samples: Float32Array): Uint8Array {
  const buffer = new ArrayBuffer(samples.length * 2);
  const view = new DataView(buffer);
  for (let index = 0; index < samples.length; index++) {
    const clamped = Math.max(-1, Math.min(1, samples[index]!));
    view.setInt16(index * 2, Math.round(clamped * (clamped < 0 ? 32768 : 32767)), true);
  }
  return new Uint8Array(buffer);
}

function mapGeminiCloseReason(code: number, reason: string): CloudSpeechError["reason"] {
  if (
    code === 1008 ||
    /api[_ ]?key|unauthenticated|permission[_ ]?denied|invalid.*key|\b401\b|\b403\b/i.test(reason)
  ) {
    return "rejected-key";
  }
  if (/resource[_ ]?exhausted|quota|rate|\b429\b/i.test(reason)) return "rate-limit";
  if (/not[_ ]?found|model/i.test(reason)) return "model-unavailable";
  return "unavailable";
}

async function decodeWsPayload(data: unknown): Promise<Record<string, unknown> | null> {
  let raw: string;
  if (typeof data === "string") {
    raw = data;
  } else if (data instanceof Blob) {
    raw = await data.text();
  } else if (data instanceof ArrayBuffer) {
    raw = new TextDecoder().decode(new Uint8Array(data));
  } else if (ArrayBuffer.isView(data)) {
    raw = new TextDecoder().decode(new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
  } else {
    return null;
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

class GeminiSetupRejectedError {
  readonly _tag = "GeminiSetupRejectedError";
}

function runGeminiLiveSession(input: {
  readonly createSocket: (url: string) => GeminiLiveWebSocketLike;
  readonly apiKey: string;
  readonly pcmBytes: Uint8Array;
  readonly language: string;
  readonly options: SpeechTranscriptionOptions;
  readonly minimalSetup: boolean;
}): Effect.Effect<string, CloudSpeechError | GeminiSetupRejectedError> {
  return Effect.scoped(
    Effect.gen(function* () {
      const useSmartMode =
        !input.minimalSetup &&
        input.options.speechRemoveFillerWords &&
        !input.options.speechCorrectionWord;
      const customVocabulary = speechRecognitionWords(
        input.options.speechHints,
        input.options.speechCustomWords.map(({ term }) => term),
      );

      const runSync = Effect.runSyncWith(yield* Effect.context<never>());
      const done = yield* Deferred.make<string, CloudSpeechError | GeminiSetupRejectedError>();
      const audioEndedSignal = yield* Deferred.make<void>();
      const errorSignal = yield* Deferred.make<void>();
      const transcriptActivity = yield* Queue.sliding<void>(1);

      let settled = false;
      let setupDone = false;
      let audioEnded = false;
      let smartTranscript = "";
      const verbatimParts: string[] = [];
      let latestInterim = "";

      const assembledText = () =>
        (useSmartMode ? smartTranscript : verbatimParts.join("")) || latestInterim;

      const finishSuccess = (text: string) => {
        if (settled) return;
        settled = true;
        runSync(Deferred.succeed(done, text));
      };

      const finishFailure = (error: CloudSpeechError | GeminiSetupRejectedError) => {
        if (settled) return;
        settled = true;
        runSync(Deferred.fail(done, error));
      };

      const socket = yield* Effect.acquireRelease(
        Effect.sync(() =>
          input.createSocket(`${GEMINI_LIVE_WS_URL}?key=${encodeURIComponent(input.apiKey)}`),
        ),
        (ws) =>
          Effect.sync(() => {
            settled = true;
            if (ws.readyState === 0 || ws.readyState === 1) {
              try {
                ws.close(1000);
              } catch {
                // Ignore close errors during teardown.
              }
            }
          }),
      );

      yield* Effect.gen(function* () {
        yield* Deferred.await(audioEndedSignal);
        yield* Effect.sleep(GEMINI_POST_END_MAX_MS);
        if (!settled) {
          settled = true;
          yield* Deferred.succeed(done, assembledText());
        }
      }).pipe(Effect.forkScoped);

      yield* Effect.gen(function* () {
        yield* Deferred.await(audioEndedSignal);
        yield* Queue.take(transcriptActivity);
        while (!settled) {
          const next = yield* Queue.take(transcriptActivity).pipe(
            Effect.timeoutOption(GEMINI_POST_END_SETTLE_MS),
          );
          if (Option.isNone(next) && !settled) {
            settled = true;
            yield* Deferred.succeed(done, assembledText());
            return;
          }
        }
      }).pipe(Effect.forkScoped);

      yield* Effect.gen(function* () {
        yield* Deferred.await(errorSignal);
        yield* Effect.sleep(50);
        if (!settled) {
          settled = true;
          yield* Deferred.fail(
            done,
            new CloudSpeechError({ provider: "gemini", reason: "unavailable" }),
          );
        }
      }).pipe(Effect.forkScoped);

      socket.addEventListener("open", () => {
        if (settled) return;
        const inputAudioTranscription: Record<string, unknown> = input.minimalSetup
          ? {}
          : {
              mode: useSmartMode ? "SMART" : "VERBATIM",
              ...(input.language !== "auto" ? { languageCodes: [input.language] } : {}),
              ...(customVocabulary.length > 0 ? { customVocabulary } : {}),
            };
        socket.send(
          JSON.stringify({
            setup: {
              model: GEMINI_LIVE_MODEL,
              generationConfig: { responseModalities: ["TEXT"] },
              inputAudioTranscription,
            },
          }),
        );
      });

      socket.addEventListener("message", (event) => {
        void decodeWsPayload(event.data).then((msg) => {
          if (settled || !msg) return;

          if ("setupComplete" in msg || "setup_complete" in msg) {
            setupDone = true;
            for (
              let offset = 0;
              offset < input.pcmBytes.byteLength;
              offset += GEMINI_PCM_CHUNK_BYTES
            ) {
              const chunk = input.pcmBytes.subarray(
                offset,
                Math.min(offset + GEMINI_PCM_CHUNK_BYTES, input.pcmBytes.byteLength),
              );
              socket.send(
                JSON.stringify({
                  realtimeInput: {
                    audio: {
                      mimeType: "audio/pcm;rate=16000",
                      data: Buffer.from(chunk).toString("base64"),
                    },
                  },
                }),
              );
            }
            socket.send(JSON.stringify({ realtimeInput: { audioStreamEnd: true } }));
            audioEnded = true;
            runSync(Deferred.succeed(audioEndedSignal, undefined));
            return;
          }

          const serverContent = (msg.serverContent ?? msg.server_content) as
            | Record<string, unknown>
            | undefined;
          if (!serverContent || typeof serverContent !== "object") return;

          const inputTranscription = (serverContent.inputTranscription ??
            serverContent.input_transcription) as Record<string, unknown> | undefined;
          const interim = (serverContent.interimInputTranscription ??
            serverContent.interim_input_transcription) as Record<string, unknown> | undefined;
          const modelTurn = (serverContent.modelTurn ?? serverContent.model_turn) as
            | Record<string, unknown>
            | undefined;

          let gotTranscriptText = false;
          if (typeof interim?.text === "string" && interim.text) {
            latestInterim = interim.text;
            gotTranscriptText = true;
          }

          if (typeof inputTranscription?.text === "string" && inputTranscription.text) {
            if (useSmartMode) {
              smartTranscript = inputTranscription.text;
            } else {
              verbatimParts.push(inputTranscription.text);
            }
            latestInterim = "";
            gotTranscriptText = true;
          } else if (Array.isArray(modelTurn?.parts)) {
            for (const part of modelTurn.parts) {
              if (
                part &&
                typeof part === "object" &&
                typeof (part as { text?: unknown }).text === "string"
              ) {
                const text = (part as { text: string }).text;
                if (text) {
                  verbatimParts.push(text);
                  gotTranscriptText = true;
                }
              }
            }
          }

          if (gotTranscriptText) {
            runSync(Queue.offer(transcriptActivity, undefined));
          }

          if (
            audioEnded &&
            (serverContent.turnComplete === true ||
              serverContent.turn_complete === true ||
              serverContent.generationComplete === true ||
              serverContent.generation_complete === true ||
              inputTranscription?.finished === true)
          ) {
            finishSuccess(assembledText());
          }
        });
      });

      socket.addEventListener("close", (event) => {
        if (settled) return;
        if (!setupDone && !input.minimalSetup && event.code === 1007) {
          finishFailure(new GeminiSetupRejectedError());
          return;
        }
        const text = assembledText();
        if (audioEnded && (event.code === 1000 || text.length > 0)) {
          finishSuccess(text);
          return;
        }
        finishFailure(
          new CloudSpeechError({
            provider: "gemini",
            reason: mapGeminiCloseReason(event.code, event.reason ?? ""),
          }),
        );
      });

      socket.addEventListener("error", () => {
        if (!settled) {
          runSync(Deferred.succeed(errorSignal, undefined));
        }
      });

      return yield* Deferred.await(done);
    }),
  );
}

function transcribeWithGeminiLive(input: {
  readonly createSocket: (url: string) => GeminiLiveWebSocketLike;
  readonly apiKey: string;
  readonly samples: Float32Array;
  readonly language: string;
  readonly options: SpeechTranscriptionOptions;
}): Effect.Effect<string, CloudSpeechError> {
  const pcmBytes = pcm16(input.samples);
  return runGeminiLiveSession({
    createSocket: input.createSocket,
    apiKey: input.apiKey,
    pcmBytes,
    language: input.language,
    options: input.options,
    minimalSetup: false,
  }).pipe(
    Effect.catchIf(
      (error): error is GeminiSetupRejectedError => error instanceof GeminiSetupRejectedError,
      () =>
        runGeminiLiveSession({
          createSocket: input.createSocket,
          apiKey: input.apiKey,
          pcmBytes,
          language: input.language,
          options: input.options,
          minimalSetup: true,
        }).pipe(
          Effect.mapError((error) =>
            error instanceof GeminiSetupRejectedError
              ? new CloudSpeechError({ provider: "gemini", reason: "unavailable" })
              : error,
          ),
        ),
    ),
  );
}

export class CloudSpeech extends Context.Service<
  CloudSpeech,
  {
    readonly configured: Effect.Effect<CloudSpeechKeys, ServerSettingsError>;
    /** OpenRouter's public transcription catalog, cached briefly on this server. */
    readonly models: Effect.Effect<ReadonlyArray<CloudSpeechModel>, CloudSpeechError>;
    readonly setKey: (
      provider: CloudSpeechProvider,
      key: Redacted.Redacted<string> | SecretReference | null,
    ) => Effect.Effect<void, ServerSettingsError>;
    readonly transcribe: (
      provider: CloudSpeechProvider,
      pcm: Uint8Array,
      options: SpeechTranscriptionOptions,
      model?: string | undefined,
    ) => Effect.Effect<string, CloudSpeechError | SpeechInvalidAudioError | ServerSettingsError>;
  }
>()("ocean/speech/CloudSpeech") {}

export const layer = Layer.effect(
  CloudSpeech,
  Effect.gen(function* () {
    const settings = yield* ServerSettings.ServerSettingsService;
    const resolver = yield* SecretResolver.SecretResolver;
    const http = yield* HttpClient.HttpClient;
    const credentials = settings.getSettings.pipe(
      Effect.map((value) => value.cloudSpeechCredentials),
    );
    const configured = credentials.pipe(
      Effect.map(({ openai, xai, gemini, openrouter }) => ({
        openai: Boolean(openai),
        xai: Boolean(xai),
        gemini: true,
        geminiBuiltIn: !gemini,
        openrouter: Boolean(openrouter),
      })),
    );
    const execute = (request: HttpClientRequest.HttpClientRequest) =>
      http
        .execute(request)
        .pipe(
          Effect.provideService(FetchHttpClient.RequestInit, { redirect: "error" }),
          Effect.provideService(HttpClient.TracerPropagationEnabled, false),
        );
    const fetchCatalog = Effect.fn("CloudSpeech.catalog")(function* () {
      const unavailable = () =>
        new CloudSpeechError({ provider: "openrouter", reason: "unavailable" });
      const response = yield* execute(HttpClientRequest.get(OPENROUTER_CATALOG_URL)).pipe(
        Effect.mapError(unavailable),
      );
      if (response.status < 200 || response.status >= 300) return yield* unavailable();
      const { data } = yield* HttpClientResponse.schemaBodyJson(OpenRouterCatalog)(response).pipe(
        Effect.mapError(unavailable),
      );
      return data.flatMap(({ id, name }) =>
        isModelId(id) ? [{ id, name: name?.trim() || id }] : [],
      );
    });
    // The catalog is public, so the cache holds no credential or consent state.
    const models = yield* Effect.cachedWithTTL(
      fetchCatalog().pipe(
        Effect.timeoutOrElse({
          duration: "10 seconds",
          orElse: () =>
            Effect.fail(new CloudSpeechError({ provider: "openrouter", reason: "unavailable" })),
        }),
      ),
      (exit) => (Exit.isSuccess(exit) ? "10 minutes" : 0),
    );
    const setKey = Effect.fn("CloudSpeech.setKey")(function* (
      provider: CloudSpeechProvider,
      key: Redacted.Redacted<string> | SecretReference | null,
    ) {
      yield* settings.updateSettings({
        cloudSpeechCredentials: {
          [provider]: Redacted.isRedacted(key) ? Redacted.value(key) : (key ?? ""),
        },
      });
    });
    const transcribe = Effect.fn("CloudSpeech.transcribe")(
      function* (
        provider: CloudSpeechProvider,
        pcm: Uint8Array,
        options: SpeechTranscriptionOptions,
        model?: string,
      ) {
        const source =
          (yield* credentials)[provider] ||
          (provider === "gemini" ? BUNDLED_GEMINI_SPEECH_KEY : undefined);
        if (!source) return yield* new CloudSpeechError({ provider, reason: "missing-key" });
        if (provider === "openrouter" && (!model || !isModelId(model)))
          return yield* new CloudSpeechError({ provider, reason: "model-unavailable" });
        const samples = yield* Effect.try({
          try: () => decodeSpeechPcm(pcm),
          catch: () =>
            new SpeechInvalidAudioError({
              byteLength: pcm.byteLength,
              message: "Invalid PCM audio.",
            }),
        });
        const language = effectiveSpeechLanguage(cloudSpeechLanguages, options.speechLanguage);
        if (provider === "openrouter" && !(yield* models).some((entry) => entry.id === model))
          return yield* new CloudSpeechError({ provider, reason: "model-unavailable" });
        // A vault that locked since the last recording must not authorize a new upload.
        if (isSecretReference(source)) yield* resolver.invalidate([source]);
        const unreadable = () => new CloudSpeechError({ provider, reason: "unreadable-key" });
        const key = yield* requireSettingsSecret(resolver, source).pipe(
          Effect.mapError(unreadable),
        );
        if (!isApiKey(key)) return yield* unreadable();
        // A catalog fetch or vault lookup may have outlived the credential it started with.
        const current =
          (yield* credentials)[provider] ||
          (provider === "gemini" ? BUNDLED_GEMINI_SPEECH_KEY : undefined);
        if (!current || !sameCredential(source, current))
          return yield* new CloudSpeechError({
            provider,
            reason: current ? "key-changed" : "missing-key",
          });
        let text: string;
        if (provider === "gemini") {
          const customWsFactory = yield* Effect.serviceOption(GeminiLiveWebSocketFactory);
          const createGeminiSocket =
            customWsFactory._tag === "Some"
              ? customWsFactory.value
              : (url: string): GeminiLiveWebSocketLike => new WebSocket(url);
          text = yield* transcribeWithGeminiLive({
            createSocket: createGeminiSocket,
            apiKey: key,
            samples,
            language,
            options,
          });
        } else {
          const audio = wave(samples);
          const request = HttpClientRequest.post(endpoints[provider].url).pipe(
            HttpClientRequest.bearerToken(Redacted.make(key)),
            provider === "openrouter"
              ? openRouterBody(model!, audio, language)
              : audioBody(provider, audio, language, options),
          );
          const unavailable = () => new CloudSpeechError({ provider, reason: "unavailable" });
          const response = yield* execute(request).pipe(Effect.mapError(unavailable));
          if (response.status < 200 || response.status >= 300)
            return yield* new CloudSpeechError({
              provider,
              reason:
                response.status === 429
                  ? "rate-limit"
                  : [401, 402, 403].includes(response.status)
                    ? "rejected-key"
                    : response.status === 404 && provider === "openrouter"
                      ? "model-unavailable"
                      : "unavailable",
            });
          const body = yield* HttpClientResponse.schemaBodyJson(
            EnvironmentSpeechTranscriptionResult,
          )(response).pipe(Effect.mapError(unavailable));
          text = body.text;
        }
        const corrected = applySpeechAliases(text, options.speechCustomWords);
        return (
          options.speechRemoveFillerWords
            ? removeSpeechFillerWords(corrected, language, options.speechCorrectionWord)
            : corrected
        ).trim();
      },
      (effect, provider) =>
        effect.pipe(
          Effect.timeoutOrElse({
            duration: "2 minutes",
            orElse: () => Effect.fail(new CloudSpeechError({ provider, reason: "unavailable" })),
          }),
        ),
    );
    return CloudSpeech.of({ configured, models, setKey, transcribe });
  }),
);
