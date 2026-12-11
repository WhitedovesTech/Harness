import {
  ProviderDriverKind,
  settingsSecretLiteral,
  TextGenerationError,
  type ModelCapabilities,
  type ServerProviderModel,
} from "@ocean/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import { ProviderDriverError } from "@ocean/provider-core/server/errors";
import type * as IdAllocator from "@ocean/provider-core/server/IdAllocator";
import { mergeProviderInstanceEnvironment } from "@ocean/provider-core/server/instanceEnvironment";
import { withInstanceIdentity } from "@ocean/provider-core/server/instanceIdentity";
import { makeManualOnlyProviderMaintenanceCapabilities } from "@ocean/provider-core/server/maintenanceResolver";
import { makeManagedServerProvider } from "@ocean/provider-core/server/managedProvider";
import type * as McpProviderSessions from "@ocean/provider-core/server/McpProviderSessions";
import * as ProviderHost from "@ocean/provider-core/server/ProviderHost";
import {
  defaultProviderContinuationIdentity,
  type ProviderDriver,
  type ProviderInstance,
} from "@ocean/provider-core/server/driver";
import {
  buildServerProvider,
  type ProviderProbeResult,
  type ServerProviderDraft,
} from "@ocean/provider-core/server/snapshotProbe";
import {
  haveProviderSnapshotSettingsChanged,
  makeProviderSnapshotSettingsSource,
  type ProviderSnapshotSettings,
} from "@ocean/provider-core/server/snapshotSettings";
import type { ProviderTextGeneration } from "@ocean/provider-core/server/textGeneration";
import { createModelCapabilities } from "@ocean/shared/model";

import { API_PRESETS, ApiSettings, resolveApiBaseUrl, resolveApiProtocol } from "../settings.ts";
import { anthropicClient } from "./anthropic.ts";
import { API_PROVIDER, makeApiAdapterV2 } from "./adapter.ts";
import { openAiClient } from "./openai.ts";
import { ApiCatalogError, redactSecret } from "./types.ts";

const decodeApiSettings = Schema.decodeSync(ApiSettings);
const EMPTY_CAPABILITIES: ModelCapabilities = createModelCapabilities({ optionDescriptors: [] });
const CATALOG_TIMEOUT_MS = 8_000;
const MAINTENANCE = makeManualOnlyProviderMaintenanceCapabilities({
  provider: API_PROVIDER,
  packageName: "api",
});

export type ApiDriverEnv =
  | IdAllocator.IdAllocatorV2
  | McpProviderSessions.McpProviderSessions
  | ProviderHost.ProviderHost
  | Path.Path;

const unsupportedTextGeneration: ProviderTextGeneration = (() => {
  const unsupported = (operation: string) =>
    Effect.fail(
      new TextGenerationError({
        operation,
        detail: "The API provider does not provide application text generation.",
      }),
    );
  return {
    generateCommitMessage: () => unsupported("generateCommitMessage"),
    generatePrContent: () => unsupported("generatePrContent"),
    generateBranchName: () => unsupported("generateBranchName"),
    generateThreadTitle: () => unsupported("generateThreadTitle"),
    generateReviewGuide: () => unsupported("generateReviewGuide"),
    generateTranscriptionPostProcessing: () => unsupported("generateTranscriptionPostProcessing"),
  };
})();

/** Typed-in models first, then whatever the endpoint lists that is not already named. */
export const apiModels = (
  settings: ApiSettings,
  fetched: ReadonlyArray<string>,
): ReadonlyArray<ServerProviderModel> => {
  const configured: ReadonlyArray<ServerProviderModel> = settings.models.map((entry, index) => ({
    slug: entry.slug,
    name: entry.name ?? entry.slug,
    isCustom: true,
    ...(index === 0 ? { isDefault: true } : {}),
    capabilities: EMPTY_CAPABILITIES,
  }));
  const known = new Set(configured.map((model) => model.slug));
  const listed = fetched
    .filter((slug) => !known.has(slug))
    .map((slug, index): ServerProviderModel => ({
      slug,
      name: slug,
      isCustom: false,
      ...(configured.length === 0 && index === 0 ? { isDefault: true } : {}),
      capabilities: EMPTY_CAPABILITIES,
    }));
  return [...configured, ...listed];
};

const fetchCatalog = (settings: ApiSettings): Promise<ReadonlyArray<string>> => {
  const client = resolveApiProtocol(settings) === "anthropic" ? anthropicClient : openAiClient;
  return client.listModels(
    { baseUrl: resolveApiBaseUrl(settings), apiKey: settingsSecretLiteral(settings.apiKey) },
    AbortSignal.timeout(CATALOG_TIMEOUT_MS),
  );
};

const presentationOf = (settings: ApiSettings, displayName: string | undefined) => ({
  displayName: displayName ?? API_PRESETS[settings.preset].label,
  showInteractionModeToggle: false,
  reportsContextWindow: true,
  supportsConversationRollback: false,
  // The loop gates commands and edits itself; there is no classifier-driven `auto` mode.
  supportedRuntimeModes: ["approval-required", "auto-accept-edits", "full-access"] as const,
});

export const buildApiSnapshot = (
  settings: ApiSettings,
  displayName: string | undefined,
  checkedAt: string,
  probe: ProviderProbeResult,
  fetched: ReadonlyArray<string> = [],
): ServerProviderDraft =>
  buildServerProvider({
    driver: API_PROVIDER,
    presentation: {
      ...presentationOf(settings, displayName),
      supportedRuntimeModes: [...presentationOf(settings, displayName).supportedRuntimeModes],
    },
    enabled: settings.enabled,
    checkedAt,
    models: apiModels(settings, fetched),
    probe,
  });

/** Passive: reads settings, and at most lists models when the user asked for that. */
export const checkApiProviderStatus = Effect.fn("ApiDriver.checkApiProviderStatus")(function* (
  settings: ApiSettings,
  displayName: string | undefined,
) {
  const checkedAt = DateTime.formatIso(yield* DateTime.now);
  const preset = API_PRESETS[settings.preset];
  const key = settingsSecretLiteral(settings.apiKey);
  const base = { installed: true, version: null } as const;
  if (!settings.enabled) {
    return buildApiSnapshot(settings, displayName, checkedAt, {
      ...base,
      status: "warning",
      auth: { status: "unknown" },
      message: "This API provider is disabled in Ocean settings.",
    });
  }
  if (resolveApiBaseUrl(settings) === "") {
    return buildApiSnapshot(settings, displayName, checkedAt, {
      ...base,
      status: "error",
      auth: { status: "unknown" },
      message: "Set a base URL for this endpoint.",
    });
  }
  if (key === "" && !preset.keyOptional) {
    return buildApiSnapshot(settings, displayName, checkedAt, {
      ...base,
      status: "error",
      auth: { status: "unauthenticated" },
      message: `Add a ${preset.label} API key.`,
    });
  }
  const auth = {
    status: "authenticated",
    type: "api_key",
    label: `${preset.label} API key`,
  } as const;
  if (settings.models.length === 0 && !settings.fetchModels) {
    return buildApiSnapshot(settings, displayName, checkedAt, {
      ...base,
      status: "warning",
      auth,
      message: "Add at least one model id, or turn on fetching the model list.",
    });
  }
  if (!settings.fetchModels) {
    return buildApiSnapshot(settings, displayName, checkedAt, { ...base, status: "ready", auth });
  }
  const fetched = yield* Effect.tryPromise({
    try: () => fetchCatalog(settings),
    catch: (cause) =>
      new ApiCatalogError({
        message: cause instanceof Error ? cause.message : "The endpoint did not answer.",
      }),
  }).pipe(Effect.result);
  if (fetched._tag === "Failure") {
    const detail = redactSecret(fetched.failure.message, key);
    return buildApiSnapshot(settings, displayName, checkedAt, {
      ...base,
      status: "warning",
      auth,
      message: `Could not list models: ${detail}`,
    });
  }
  return buildApiSnapshot(
    settings,
    displayName,
    checkedAt,
    { ...base, status: "ready", auth },
    fetched.success,
  );
});

export const ApiDriver: ProviderDriver<ApiSettings, ApiDriverEnv> = {
  driverKind: ProviderDriverKind.make("api"),
  metadata: {
    displayName: "API",
    hasDefaultInstance: false,
    supportsMultipleInstances: true,
  },
  configSchema: ApiSettings,
  defaultConfig: (): ApiSettings => decodeApiSettings({}),
  create: Effect.fn("ApiDriver.create")(function* ({
    instanceId,
    displayName,
    accentColor,
    environment,
    enabled,
    config,
  }) {
    const path = yield* Path.Path;
    const host = yield* ProviderHost.ProviderHost;
    const processEnv = yield* mergeProviderInstanceEnvironment(environment);
    const continuationIdentity = defaultProviderContinuationIdentity({
      driverKind: API_PROVIDER,
      instanceId,
    });
    const stampIdentity = withInstanceIdentity({
      instanceId,
      driverKind: API_PROVIDER,
      displayName,
      accentColor,
      continuationGroupKey: continuationIdentity.continuationKey,
    });
    const effectiveConfig = { ...config, enabled } satisfies ApiSettings;

    const snapshotSettings = yield* makeProviderSnapshotSettingsSource(effectiveConfig);
    const snapshot = yield* makeManagedServerProvider<ProviderSnapshotSettings<ApiSettings>>({
      resolveMaintenance: () => Effect.succeed(MAINTENANCE),
      getSettings: snapshotSettings.getSettings,
      streamSettings: snapshotSettings.streamSettings,
      haveSettingsChanged: haveProviderSnapshotSettingsChanged,
      initialSnapshot: Effect.fn("ApiDriver.initialSnapshot")(function* (settings) {
        const checkedAt = DateTime.formatIso(yield* DateTime.now);
        return buildApiSnapshot(settings.provider, displayName, checkedAt, {
          installed: true,
          version: null,
          status: "warning",
          auth: { status: "unknown" },
          message: "Checking the endpoint...",
        });
      }, Effect.map(stampIdentity)),
      checkProvider: checkApiProviderStatus(effectiveConfig, displayName).pipe(
        Effect.map(stampIdentity),
      ),
    }).pipe(
      Effect.mapError(
        (cause) =>
          new ProviderDriverError({
            driver: API_PROVIDER,
            instanceId,
            detail: "Failed to build the API provider snapshot.",
            cause,
          }),
      ),
    );

    const orchestrationAdapter = yield* makeApiAdapterV2({
      instanceId,
      settings: effectiveConfig,
      environment: processEnv,
      historyDirectory: path.join(host.paths.stateDir, "api-provider", instanceId),
    }).pipe(
      Effect.mapError(
        (cause) =>
          new ProviderDriverError({
            driver: API_PROVIDER,
            instanceId,
            detail: "Failed to build the API orchestration adapter.",
            cause,
          }),
      ),
    );

    return {
      instanceId,
      driverKind: API_PROVIDER,
      continuationIdentity,
      displayName,
      accentColor,
      enabled,
      snapshot,
      orchestrationAdapter,
      textGeneration: unsupportedTextGeneration,
    } satisfies ProviderInstance;
  }),
};
