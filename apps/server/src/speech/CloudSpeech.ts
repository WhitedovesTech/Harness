import {
  CloudSpeechApiKey,
  CloudSpeechError,
  CloudSpeechModel,
  CloudSpeechModelId,
  SettingsSecretValue,
  SpeechStreamText,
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
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import { FetchHttpClient, HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";
import * as ServerSettings from "../serverSettings.ts";
import { requireSettingsSecret } from "../secrets/settingsSecretValue.ts";
import { Account } from "../account/Account.ts";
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
const GEMINI_LIVE_MODEL = "models/gemini-transcribe-live-1";
const GEMINI_LIVE_WS_URL =
  "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent";
// Ephemeral tokens from Control only open against the constrained v1alpha endpoint.
const GEMINI_LIVE_TOKEN_WS_URL =
  "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1alpha.GenerativeService.BidiGenerateContentConstrained";
const GEMINI_PCM_CHUNK_BYTES = 16_000;
const GEMINI_SETUP_TIMEOUT_MS = 15_000;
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

function parseWsJson(raw: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function decodeWsPayload(data: unknown, onDecoded: (msg: Record<string, unknown>) => void): void {
  if (typeof data === "string") {
    const msg = parseWsJson(data);
    if (msg) onDecoded(msg);
    return;
  }
  if (data instanceof ArrayBuffer) {
    const msg = parseWsJson(new TextDecoder().decode(new Uint8Array(data)));
    if (msg) onDecoded(msg);
    return;
  }
  if (ArrayBuffer.isView(data)) {
    const msg = parseWsJson(
      new TextDecoder().decode(new Uint8Array(data.buffer, data.byteOffset, data.byteLength)),
    );
    if (msg) onDecoded(msg);
    return;
  }
  if (data instanceof Blob) {
    void data.text().then((raw) => {
      const msg = parseWsJson(raw);
      if (msg) onDecoded(msg);
    });
  }
}

class GeminiSetupRejectedError {
  readonly _tag = "GeminiSetupRejectedError";
}

function joinTranscriptSegment(prefix: string, suffix: string): string {
  if (!prefix) return suffix;
  if (!suffix) return prefix;
  const needsSpace = !/\s$/.test(prefix) && !/^\s/.test(suffix);
  return `${prefix}${needsSpace ? " " : ""}${suffix}`;
}

function matchNormalizedPrefixLength(
  text: string,
  prefix: string,
  minWords: number,
): number | null {
  if (!prefix) return null;
  if (text.startsWith(prefix)) return prefix.length;
  const words = prefix
    .replace(/[.,!?;:\s]+$/, "")
    .split(/[\s.,!?;:]+/)
    .filter(Boolean);
  if (words.length < minWords) return null;
  const pattern = new RegExp(
    `^[\\s.,!?;:]*${words.map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("[\\s.,!?;:]+")}(?=$|[\\s.,!?;:])`,
    "i",
  );
  return pattern.exec(text)?.[0].length ?? null;
}

function splitSmartTranscript(smartTranscript: string, latestInterim: string): SpeechStreamText {
  if (!smartTranscript) return { committed: "", tentative: latestInterim };
  if (!latestInterim) return { committed: smartTranscript, tentative: "" };
  const matched = matchNormalizedPrefixLength(latestInterim, smartTranscript, 1);
  if (matched !== null) {
    return {
      committed: smartTranscript,
      tentative: latestInterim.slice(matched),
    };
  }
  const needsSpace = !/\s$/.test(smartTranscript) && !/^\s/.test(latestInterim);
  return {
    committed: smartTranscript,
    tentative: `${needsSpace ? " " : ""}${latestInterim}`,
  };
}

function finalizeCloudTranscript(
  text: string,
  language: string,
  options: SpeechTranscriptionOptions,
): string {
  const corrected = applySpeechAliases(text, options.speechCustomWords);
  return (
    options.speechRemoveFillerWords
      ? removeSpeechFillerWords(corrected, language, options.speechCorrectionWord)
      : corrected
  ).trim();
}

type GeminiLiveSessionHandle = {
  readonly sendAudio: (pcmBytes: Uint8Array) => Effect.Effect<void, CloudSpeechError>;
  readonly finish: (initialPostEndTimeoutMs: number) => Effect.Effect<string, CloudSpeechError>;
  readonly updates: Stream.Stream<SpeechStreamText, CloudSpeechError>;
};

// NTREA: the URL carries a credential; keep it out of logs and error messages.
function geminiLiveUrl(credential: { readonly key: string } | { readonly token: string }) {
  return "token" in credential
    ? `${GEMINI_LIVE_TOKEN_WS_URL}?access_token=${encodeURIComponent(credential.token)}`
    : `${GEMINI_LIVE_WS_URL}?key=${encodeURIComponent(credential.key)}`;
}

function sendGeminiAudioChunk(socket: GeminiLiveWebSocketLike, chunk: Uint8Array) {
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

function sendGeminiAudioEnd(socket: GeminiLiveWebSocketLike) {
  socket.send(JSON.stringify({ realtimeInput: { audioStreamEnd: true } }));
}

const openGeminiLiveSessionAttempt = Effect.fn("CloudSpeech.openGeminiLiveSessionAttempt")(
  function* (input: {
    readonly createSocket: (url: string) => GeminiLiveWebSocketLike;
    readonly connectUrl: Effect.Effect<string, CloudSpeechError>;
    readonly language: string;
    readonly options: SpeechTranscriptionOptions;
    readonly minimalSetup: boolean;
  }) {
    const useSmartMode =
      !input.minimalSetup &&
      input.options.speechRemoveFillerWords &&
      !input.options.speechCorrectionWord;
    const customVocabulary = speechRecognitionWords(
      input.options.speechHints,
      input.options.speechCustomWords.map(({ term }) => term),
    );

    const scope = yield* Effect.scope;
    const runSync = Effect.runSyncWith(yield* Effect.context<never>());
    const setupDoneDeferred = yield* Deferred.make<
      void,
      CloudSpeechError | GeminiSetupRejectedError
    >();
    const doneDeferred = yield* Deferred.make<string, CloudSpeechError>();
    const postEndActivity = yield* Queue.sliding<void>(1);
    const updatesQueue = yield* Queue.unbounded<SpeechStreamText, CloudSpeechError | Cause.Done>();
    const errorSignal = yield* Deferred.make<void>();

    yield* Effect.addFinalizer(() => Queue.shutdown(updatesQueue));

    let settled = false;
    let setupDone = false;
    let audioEnded = false;
    let terminalError: CloudSpeechError | undefined;
    let priorSmartText = "";
    let currentTurnSmart = "";
    let turnCompleted = false;
    let pendingTurnBreak = false;
    const verbatimParts: string[] = [];
    let latestInterim = "";
    let lastEmittedCommitted = "";
    let lastEmittedTentative = "";

    const rawAssembledText = () => {
      if (useSmartMode) {
        return joinTranscriptSegment(priorSmartText, currentTurnSmart || latestInterim);
      }
      if (verbatimParts.length === 0) return latestInterim;
      const prefix = verbatimParts.join("");
      return latestInterim
        ? pendingTurnBreak
          ? joinTranscriptSegment(prefix, latestInterim)
          : `${prefix}${latestInterim}`
        : prefix;
    };

    const liveSnapshot = (): SpeechStreamText => {
      const raw = useSmartMode
        ? (() => {
            const current = splitSmartTranscript(currentTurnSmart, latestInterim);
            if (!priorSmartText) return current;
            if (current.committed) {
              return {
                committed: joinTranscriptSegment(priorSmartText, current.committed),
                tentative: current.tentative,
              };
            }
            return {
              committed: priorSmartText,
              tentative: current.tentative
                ? /^\s/.test(current.tentative)
                  ? current.tentative
                  : `${/\s$/.test(priorSmartText) ? "" : " "}${current.tentative}`
                : "",
            };
          })()
        : {
            committed: verbatimParts.join(""),
            tentative:
              latestInterim && pendingTurnBreak && verbatimParts.length > 0
                ? /^\s/.test(latestInterim)
                  ? latestInterim
                  : `${/\s$/.test(verbatimParts.at(-1) ?? "") ? "" : " "}${latestInterim}`
                : latestInterim,
          };
      return {
        committed: applySpeechAliases(raw.committed, input.options.speechCustomWords),
        tentative: applySpeechAliases(raw.tentative, input.options.speechCustomWords),
      };
    };

    const finishSuccess = (text: string) => {
      if (settled) return;
      settled = true;
      runSync(Queue.end(updatesQueue));
      runSync(Deferred.succeed(doneDeferred, text));
    };

    const failSession = (error: CloudSpeechError | GeminiSetupRejectedError) => {
      if (settled) return;
      settled = true;
      if (!setupDone) {
        runSync(Deferred.fail(setupDoneDeferred, error));
        return;
      }
      const cloudError =
        error instanceof GeminiSetupRejectedError
          ? new CloudSpeechError({ provider: "gemini", reason: "unavailable" })
          : error;
      terminalError = cloudError;
      runSync(Queue.fail(updatesQueue, cloudError));
      runSync(Deferred.fail(doneDeferred, cloudError));
    };

    // Resolved per attempt: a single-use token cannot be reused for the minimal-setup retry.
    const url = yield* input.connectUrl;
    const socket = yield* Effect.acquireRelease(
      Effect.sync(() => input.createSocket(url)),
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
      yield* Deferred.await(errorSignal);
      yield* Effect.sleep(50);
      if (!settled) {
        failSession(new CloudSpeechError({ provider: "gemini", reason: "unavailable" }));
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
      decodeWsPayload(event.data, (msg) => {
        if (settled) return;

        if ("setupComplete" in msg || "setup_complete" in msg) {
          setupDone = true;
          runSync(Deferred.succeed(setupDoneDeferred, undefined));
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
        const rollTurnSmartIfNeeded = (incoming: string) => {
          if (!turnCompleted) return;
          turnCompleted = false;
          if (
            currentTurnSmart &&
            matchNormalizedPrefixLength(incoming, currentTurnSmart, 2) === null
          ) {
            priorSmartText = joinTranscriptSegment(priorSmartText, currentTurnSmart);
            currentTurnSmart = "";
          }
        };

        if (typeof interim?.text === "string" && interim.text) {
          if (useSmartMode) rollTurnSmartIfNeeded(interim.text);
          latestInterim = interim.text;
          gotTranscriptText = true;
        }

        if (typeof inputTranscription?.text === "string" && inputTranscription.text) {
          if (useSmartMode) {
            rollTurnSmartIfNeeded(inputTranscription.text);
            currentTurnSmart = inputTranscription.text;
          } else {
            const prev = verbatimParts.at(-1);
            if (
              pendingTurnBreak &&
              prev &&
              !/\s$/.test(prev) &&
              !/^\s/.test(inputTranscription.text)
            ) {
              verbatimParts.push(" ");
            }
            pendingTurnBreak = false;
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
                const prev = verbatimParts.at(-1);
                if (pendingTurnBreak && prev && !/\s$/.test(prev) && !/^\s/.test(text)) {
                  verbatimParts.push(" ");
                }
                pendingTurnBreak = false;
                verbatimParts.push(text);
                latestInterim = "";
                gotTranscriptText = true;
              }
            }
          }
        }

        if (gotTranscriptText) {
          const snapshot = liveSnapshot();
          if (
            snapshot.committed !== lastEmittedCommitted ||
            snapshot.tentative !== lastEmittedTentative
          ) {
            lastEmittedCommitted = snapshot.committed;
            lastEmittedTentative = snapshot.tentative;
            runSync(Queue.offer(updatesQueue, snapshot));
          }
          if (audioEnded) runSync(Queue.offer(postEndActivity, undefined));
        }

        const isTurnEnd =
          serverContent.turnComplete === true ||
          serverContent.turn_complete === true ||
          serverContent.generationComplete === true ||
          serverContent.generation_complete === true ||
          inputTranscription?.finished === true;
        if (isTurnEnd) {
          if (audioEnded) {
            finishSuccess(rawAssembledText());
          } else if (serverContent.turnComplete === true || serverContent.turn_complete === true) {
            if (useSmartMode) turnCompleted = true;
            else if (verbatimParts.length > 0) pendingTurnBreak = true;
          }
        }
      });
    });

    socket.addEventListener("close", (event) => {
      if (settled) return;
      if (!setupDone && !input.minimalSetup && event.code === 1007) {
        failSession(new GeminiSetupRejectedError());
        return;
      }
      const text = rawAssembledText();
      if (audioEnded && (event.code === 1000 || text.length > 0)) {
        finishSuccess(text);
        return;
      }
      failSession(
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

    yield* Deferred.await(setupDoneDeferred).pipe(
      Effect.timeoutOrElse({
        duration: GEMINI_SETUP_TIMEOUT_MS,
        orElse: () =>
          Effect.fail(new CloudSpeechError({ provider: "gemini", reason: "unavailable" })),
      }),
    );

    const sendAudio = Effect.fn("CloudSpeech.sendAudio")(function* (pcmBytes: Uint8Array) {
      if (terminalError) return yield* terminalError;
      if (settled || audioEnded) return;
      for (let offset = 0; offset < pcmBytes.byteLength; offset += GEMINI_PCM_CHUNK_BYTES) {
        const chunk = pcmBytes.subarray(
          offset,
          Math.min(offset + GEMINI_PCM_CHUNK_BYTES, pcmBytes.byteLength),
        );
        yield* Effect.try({
          try: () => sendGeminiAudioChunk(socket, chunk),
          catch: () => new CloudSpeechError({ provider: "gemini", reason: "unavailable" }),
        });
      }
    });

    const finish = Effect.fn("CloudSpeech.finish")(function* (initialPostEndTimeoutMs: number) {
      if (terminalError) return yield* terminalError;
      if (settled) return yield* Deferred.await(doneDeferred);
      audioEnded = true;
      yield* Effect.gen(function* () {
        yield* Effect.sleep(GEMINI_POST_END_MAX_MS);
        finishSuccess(rawAssembledText());
      }).pipe(Effect.forkIn(scope));
      yield* Effect.gen(function* () {
        let waitMs = initialPostEndTimeoutMs;
        while (true) {
          if (settled) return;
          const next = yield* Queue.take(postEndActivity).pipe(Effect.timeoutOption(waitMs));
          if (settled) return;
          if (Option.isNone(next)) {
            finishSuccess(rawAssembledText());
            return;
          }
          waitMs = GEMINI_POST_END_SETTLE_MS;
        }
      }).pipe(Effect.forkIn(scope));
      const endExit = yield* Effect.try({
        try: () => sendGeminiAudioEnd(socket),
        catch: () => new CloudSpeechError({ provider: "gemini", reason: "unavailable" }),
      }).pipe(Effect.exit);
      if (Exit.isFailure(endExit)) {
        const text = rawAssembledText();
        if (text.length > 0) finishSuccess(text);
        else failSession(new CloudSpeechError({ provider: "gemini", reason: "unavailable" }));
      }
      return yield* Deferred.await(doneDeferred);
    });

    return {
      sendAudio,
      finish,
      updates: Stream.fromQueue(updatesQueue),
    } satisfies GeminiLiveSessionHandle;
  },
);

function openGeminiLiveSession(input: {
  readonly createSocket: (url: string) => GeminiLiveWebSocketLike;
  readonly connectUrl: Effect.Effect<string, CloudSpeechError>;
  readonly language: string;
  readonly options: SpeechTranscriptionOptions;
}): Effect.Effect<GeminiLiveSessionHandle, CloudSpeechError, Scope.Scope> {
  const startAttempt = Effect.fn("CloudSpeech.startAttempt")(function* (minimalSetup: boolean) {
    const attemptScope = yield* Scope.fork(yield* Effect.scope);
    return yield* openGeminiLiveSessionAttempt({ ...input, minimalSetup }).pipe(
      Scope.provide(attemptScope),
      Effect.onError((cause) => Scope.close(attemptScope, Exit.failCause(cause))),
    );
  });
  return startAttempt(false).pipe(
    Effect.catchIf(
      (error): error is GeminiSetupRejectedError => error instanceof GeminiSetupRejectedError,
      () =>
        startAttempt(true).pipe(
          Effect.mapError((error) =>
            error instanceof GeminiSetupRejectedError
              ? new CloudSpeechError({ provider: "gemini", reason: "unavailable" })
              : error,
          ),
        ),
    ),
  );
}

function transcribeWithGeminiLive(input: {
  readonly createSocket: (url: string) => GeminiLiveWebSocketLike;
  readonly connectUrl: Effect.Effect<string, CloudSpeechError>;
  readonly samples: Float32Array;
  readonly language: string;
  readonly options: SpeechTranscriptionOptions;
}): Effect.Effect<string, CloudSpeechError> {
  return Effect.scoped(
    Effect.gen(function* () {
      const session = yield* openGeminiLiveSession({
        createSocket: input.createSocket,
        connectUrl: input.connectUrl,
        language: input.language,
        options: input.options,
      });
      yield* session.sendAudio(pcm16(input.samples));
      return yield* session.finish(GEMINI_POST_END_MAX_MS);
    }),
  );
}

export type CloudSpeechStream = {
  readonly feed: (
    pcm: Uint8Array,
  ) => Effect.Effect<void, CloudSpeechError | SpeechInvalidAudioError>;
  readonly finish: Effect.Effect<string, CloudSpeechError>;
  readonly updates: Stream.Stream<SpeechStreamText, CloudSpeechError>;
};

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
    readonly startStream: (
      provider: CloudSpeechProvider,
      options: SpeechTranscriptionOptions,
    ) => Effect.Effect<CloudSpeechStream, CloudSpeechError | ServerSettingsError, Scope.Scope>;
  }
>()("ocean/speech/CloudSpeech") {}

export const layer = Layer.effect(
  CloudSpeech,
  Effect.gen(function* () {
    const settings = yield* ServerSettings.ServerSettingsService;
    const resolver = yield* SecretResolver.SecretResolver;
    const http = yield* HttpClient.HttpClient;
    const account = yield* Effect.serviceOption(Account);
    const managedGeminiAvailable = Option.isSome(account)
      ? account.value.geminiLiveAvailable
      : Effect.succeed(false);
    const credentials = settings.getSettings.pipe(
      Effect.map((value) => value.cloudSpeechCredentials),
    );
    const configured = Effect.all([credentials, managedGeminiAvailable]).pipe(
      Effect.map(([{ openai, xai, gemini, openrouter }, managed]) => ({
        openai: Boolean(openai),
        xai: Boolean(xai),
        gemini: Boolean(gemini || managed),
        geminiBuiltIn: !gemini && managed,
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
    const readCredential = (provider: CloudSpeechProvider) =>
      credentials.pipe(Effect.map((creds) => creds[provider]));
    const requireCredentialSource = Effect.fn("CloudSpeech.requireCredentialSource")(function* (
      provider: CloudSpeechProvider,
      model?: string,
    ) {
      const source = yield* readCredential(provider);
      if (!source) return yield* new CloudSpeechError({ provider, reason: "missing-key" });
      if (provider === "openrouter" && (!model || !isModelId(model)))
        return yield* new CloudSpeechError({ provider, reason: "model-unavailable" });
      return source;
    });
    const resolveCredentialKey = Effect.fn("CloudSpeech.resolveCredentialKey")(function* (
      provider: CloudSpeechProvider,
      source: Exclude<SettingsSecretValue, "">,
      model?: string,
    ) {
      if (provider === "openrouter" && !(yield* models).some((entry) => entry.id === model))
        return yield* new CloudSpeechError({ provider, reason: "model-unavailable" });
      // A vault that locked since the last recording must not authorize a new upload.
      if (isSecretReference(source)) yield* resolver.invalidate([source]);
      const unreadable = () => new CloudSpeechError({ provider, reason: "unreadable-key" });
      const key = yield* requireSettingsSecret(resolver, source).pipe(Effect.mapError(unreadable));
      if (!isApiKey(key)) return yield* unreadable();
      // A catalog fetch or vault lookup may have outlived the credential it started with.
      const current = yield* readCredential(provider);
      if (!current || !sameCredential(source, current))
        return yield* new CloudSpeechError({
          provider,
          reason: current ? "key-changed" : "missing-key",
        });
      return key;
    });
    const createGeminiLiveSocketFactory = Effect.gen(function* () {
      const customWsFactory = yield* Effect.serviceOption(GeminiLiveWebSocketFactory);
      return customWsFactory._tag === "Some"
        ? customWsFactory.value
        : (url: string): GeminiLiveWebSocketLike => new WebSocket(url);
    });
    // Gemini has two credential routes: a personal key, or a token minted per connection by Control.
    const requireGeminiSource = Effect.fn("CloudSpeech.requireGeminiSource")(function* () {
      const source = yield* readCredential("gemini");
      if (source) return source;
      if (yield* managedGeminiAvailable) return undefined;
      return yield* new CloudSpeechError({ provider: "gemini", reason: "missing-key" });
    });
    // NTREA: operator keys never leave Control; each connection gets a fresh single-use token.
    const operatorGeminiUrl = Option.isSome(account)
      ? account.value.geminiLiveToken.pipe(
          Effect.map(({ token }) => geminiLiveUrl({ token })),
          Effect.mapError(
            (error) =>
              new CloudSpeechError({
                provider: "gemini",
                reason: error.code === "rate_limited" ? "rate-limit" : "unavailable",
              }),
          ),
        )
      : Effect.fail(new CloudSpeechError({ provider: "gemini", reason: "missing-key" }));
    const geminiConnectUrl = Effect.fn("CloudSpeech.geminiConnectUrl")(function* (
      source: Exclude<SettingsSecretValue, ""> | undefined,
    ) {
      if (!source) return operatorGeminiUrl;
      const key = yield* resolveCredentialKey("gemini", source);
      return Effect.succeed(geminiLiveUrl({ key }));
    });
    const transcribeGemini = Effect.fn("CloudSpeech.transcribeGemini")(function* (
      pcm: Uint8Array,
      options: SpeechTranscriptionOptions,
    ) {
      const source = yield* requireGeminiSource();
      const samples = yield* Effect.try({
        try: () => decodeSpeechPcm(pcm),
        catch: () =>
          new SpeechInvalidAudioError({
            byteLength: pcm.byteLength,
            message: "Invalid PCM audio.",
          }),
      });
      const language = effectiveSpeechLanguage(cloudSpeechLanguages, options.speechLanguage);
      const connectUrl = yield* geminiConnectUrl(source);
      const createGeminiSocket = yield* createGeminiLiveSocketFactory;
      const text = yield* transcribeWithGeminiLive({
        createSocket: createGeminiSocket,
        connectUrl,
        samples,
        language,
        options,
      });
      return finalizeCloudTranscript(text, language, options);
    });
    const transcribe = Effect.fn("CloudSpeech.transcribe")(
      function* (
        provider: CloudSpeechProvider,
        pcm: Uint8Array,
        options: SpeechTranscriptionOptions,
        model?: string,
      ) {
        if (provider === "gemini") return yield* transcribeGemini(pcm, options);
        const source = yield* requireCredentialSource(provider, model);
        const samples = yield* Effect.try({
          try: () => decodeSpeechPcm(pcm),
          catch: () =>
            new SpeechInvalidAudioError({
              byteLength: pcm.byteLength,
              message: "Invalid PCM audio.",
            }),
        });
        const language = effectiveSpeechLanguage(cloudSpeechLanguages, options.speechLanguage);
        const key = yield* resolveCredentialKey(provider, source, model);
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
        const body = yield* HttpClientResponse.schemaBodyJson(EnvironmentSpeechTranscriptionResult)(
          response,
        ).pipe(Effect.mapError(unavailable));
        return finalizeCloudTranscript(body.text, language, options);
      },
      (effect, provider) =>
        effect.pipe(
          Effect.timeoutOrElse({
            duration: "2 minutes",
            orElse: () => Effect.fail(new CloudSpeechError({ provider, reason: "unavailable" })),
          }),
        ),
    );
    const startStream = Effect.fn("CloudSpeech.startStream")(function* (
      provider: CloudSpeechProvider,
      options: SpeechTranscriptionOptions,
    ) {
      if (provider !== "gemini") {
        return yield* new CloudSpeechError({ provider, reason: "unavailable" });
      }
      const source = yield* requireGeminiSource();
      const language = effectiveSpeechLanguage(cloudSpeechLanguages, options.speechLanguage);
      const connectUrl = yield* geminiConnectUrl(source);
      const createGeminiSocket = yield* createGeminiLiveSocketFactory;
      const session = yield* openGeminiLiveSession({
        createSocket: createGeminiSocket,
        connectUrl,
        language,
        options,
      });
      return {
        feed: Effect.fn("CloudSpeech.feedStream")(function* (pcm: Uint8Array) {
          const samples = yield* Effect.try({
            try: () => decodeSpeechPcm(pcm),
            catch: () =>
              new SpeechInvalidAudioError({
                byteLength: pcm.byteLength,
                message: "Invalid PCM audio.",
              }),
          });
          yield* session.sendAudio(pcm16(samples));
        }),
        finish: session
          .finish(GEMINI_POST_END_SETTLE_MS)
          .pipe(Effect.map((text) => finalizeCloudTranscript(text, language, options))),
        updates: session.updates,
      } satisfies CloudSpeechStream;
    });
    return CloudSpeech.of({ configured, models, setKey, transcribe, startStream });
  }),
);
