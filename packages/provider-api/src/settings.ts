// Shared with the client settings form; keep schema code browser-safe.
import {
  makeProviderSettingsSchema,
  PositiveInt,
  secretSetting,
  SettingsSecretValue,
  TrimmedNonEmptyString,
  TrimmedString,
} from "@ocean/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

export type ApiWireProtocol = "openai" | "anthropic";

export interface ApiPreset {
  readonly label: string;
  /** Includes the version prefix; the protocol appends `/chat/completions` or `/messages`. */
  readonly baseUrl: string;
  readonly protocol: ApiWireProtocol;
  /** Local servers answer without a key. */
  readonly keyOptional: boolean;
  /** The endpoint answers `GET /models`, so the catalog can be fetched instead of typed in. */
  readonly listsModels: boolean;
}

export const API_PRESETS = {
  openai: {
    label: "OpenAI",
    baseUrl: "https://api.openai.com/v1",
    protocol: "openai",
    keyOptional: false,
    listsModels: true,
  },
  anthropic: {
    label: "Anthropic",
    baseUrl: "https://api.anthropic.com/v1",
    protocol: "anthropic",
    keyOptional: false,
    listsModels: true,
  },
  google: {
    label: "Google Gemini",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
    protocol: "openai",
    keyOptional: false,
    listsModels: true,
  },
  openrouter: {
    label: "OpenRouter",
    baseUrl: "https://openrouter.ai/api/v1",
    protocol: "openai",
    keyOptional: false,
    listsModels: true,
  },
  groq: {
    label: "Groq",
    baseUrl: "https://api.groq.com/openai/v1",
    protocol: "openai",
    keyOptional: false,
    listsModels: true,
  },
  deepseek: {
    label: "DeepSeek",
    baseUrl: "https://api.deepseek.com",
    protocol: "openai",
    keyOptional: false,
    listsModels: true,
  },
  mistral: {
    label: "Mistral",
    baseUrl: "https://api.mistral.ai/v1",
    protocol: "openai",
    keyOptional: false,
    listsModels: true,
  },
  xai: {
    label: "xAI",
    baseUrl: "https://api.x.ai/v1",
    protocol: "openai",
    keyOptional: false,
    listsModels: true,
  },
  ollama: {
    label: "Ollama",
    baseUrl: "http://localhost:11434/v1",
    protocol: "openai",
    keyOptional: true,
    listsModels: true,
  },
  lmstudio: {
    label: "LM Studio",
    baseUrl: "http://localhost:1234/v1",
    protocol: "openai",
    keyOptional: true,
    listsModels: true,
  },
  custom: {
    label: "Custom endpoint",
    baseUrl: "",
    protocol: "openai",
    keyOptional: true,
    listsModels: false,
  },
} as const satisfies Record<string, ApiPreset>;

export type ApiPresetId = keyof typeof API_PRESETS;
export const API_PRESET_IDS = Object.keys(API_PRESETS) as ReadonlyArray<ApiPresetId>;

export const DEFAULT_API_CONTEXT_WINDOW = 128_000;

export const ApiModelSetting = Schema.Struct({
  slug: TrimmedNonEmptyString,
  name: Schema.optionalKey(TrimmedNonEmptyString),
  /** Tokens; compaction starts at 80% of it. Defaults to {@link DEFAULT_API_CONTEXT_WINDOW}. */
  contextWindow: Schema.optionalKey(PositiveInt),
  /** Anthropic requires an output cap; 8192 when unset. */
  maxOutputTokens: Schema.optionalKey(PositiveInt),
});
export type ApiModelSetting = typeof ApiModelSetting.Type;

export const ApiSettings = makeProviderSettingsSchema(
  {
    enabled: Schema.Boolean.pipe(
      Schema.withDecodingDefault(Effect.succeed(true)),
      Schema.annotateKey({ providerSettingsForm: { hidden: true } }),
    ),
    preset: Schema.Literals(API_PRESET_IDS as [ApiPresetId, ...Array<ApiPresetId>]).pipe(
      Schema.withDecodingDefault(Effect.succeed<ApiPresetId>("custom")),
      Schema.annotateKey({
        title: "Provider",
        description: "Which API this instance talks to.",
      }),
    ),
    protocol: Schema.Literals(["openai", "anthropic"]).pipe(
      Schema.withDecodingDefault(Effect.succeed<ApiWireProtocol>("openai")),
      Schema.annotateKey({
        title: "Protocol",
        description: "Only used by the custom preset; every other preset fixes its protocol.",
      }),
    ),
    baseUrl: TrimmedString.pipe(
      Schema.withDecodingDefault(Effect.succeed("")),
      Schema.annotateKey({
        title: "Base URL",
        description: "Leave blank to use the provider's own address.",
        providerSettingsForm: { placeholder: "https://api.example.com/v1", clearWhenEmpty: "omit" },
      }),
    ),
    apiKey: SettingsSecretValue.pipe(
      secretSetting,
      Schema.withDecodingDefault(Effect.succeed("")),
      Schema.annotateKey({
        title: "API key",
        description: "Stored separately on the host.",
        providerSettingsForm: {
          control: "password",
          placeholder: "sk-...",
          clearWhenEmpty: "omit",
        },
      }),
    ),
    models: Schema.Array(ApiModelSetting).pipe(
      Schema.withDecodingDefault(Effect.succeed([])),
      Schema.annotateKey({ providerSettingsForm: { hidden: true } }),
    ),
    fetchModels: Schema.Boolean.pipe(
      Schema.withDecodingDefault(Effect.succeed(false)),
      Schema.annotateKey({
        title: "Fetch model list",
        description: "Also list the models the endpoint reports at /models.",
      }),
    ),
  },
  {
    order: ["preset", "protocol", "baseUrl", "apiKey", "fetchModels"],
  },
);
export type ApiSettings = typeof ApiSettings.Type;

export const resolveApiProtocol = (
  settings: Pick<ApiSettings, "preset" | "protocol">,
): ApiWireProtocol =>
  settings.preset === "custom" ? settings.protocol : API_PRESETS[settings.preset].protocol;

/** The address requests go to, with no trailing slash. */
export const resolveApiBaseUrl = (settings: Pick<ApiSettings, "preset" | "baseUrl">): string =>
  (settings.baseUrl.trim() || API_PRESETS[settings.preset].baseUrl).replace(/\/+$/, "");

export const resolveApiContextWindow = (
  settings: Pick<ApiSettings, "models">,
  model: string,
): number =>
  settings.models.find((entry) => entry.slug === model)?.contextWindow ??
  DEFAULT_API_CONTEXT_WINDOW;
