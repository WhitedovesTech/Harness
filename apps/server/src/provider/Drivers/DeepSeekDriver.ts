import {
  DeepSeekSettings,
  type ModelCapabilities,
  type OrchestrationV2ProviderCapabilities,
  ProviderDriverKind,
  type ServerProviderAuth,
  type ServerProviderModel,
  TextGenerationError,
} from "@ocean/contracts";
import * as AcpSessionRuntime from "@ocean/provider-acp/server/AcpSessionRuntime";
import {
  AcpProviderCapabilitiesV2,
  makeAcpAdapterV2,
  type AcpAdapterV2Flavor,
  type AcpAdapterV2RuntimeInput,
} from "@ocean/provider-acp/server/adapter";
import { makeAcpNativeLoggerFactory } from "@ocean/provider-acp/server/nativeLogging";
import { findModelConfigOption } from "@ocean/provider-acp/server/runtimeModel";
import {
  ProviderAdapterDriverCreateError,
  type ProviderAdapterDriver,
  type ProviderAdapterDriverCreateInput,
} from "@ocean/provider-core/server/adapterDriver";
import {
  defaultProviderContinuationIdentity,
  type ProviderDriver,
  type ProviderInstance,
} from "@ocean/provider-core/server/driver";
import { ProviderDriverError } from "@ocean/provider-core/server/errors";
import { makeProviderFailure } from "@ocean/provider-core/server/failure";
import type * as IdAllocator from "@ocean/provider-core/server/IdAllocator";
import { mergeProviderInstanceEnvironment } from "@ocean/provider-core/server/instanceEnvironment";
import { withInstanceIdentity } from "@ocean/provider-core/server/instanceIdentity";
import { makeManualOnlyProviderMaintenanceCapabilities } from "@ocean/provider-core/server/maintenanceResolver";
import { makeManagedServerProvider } from "@ocean/provider-core/server/managedProvider";
import type * as McpProviderSessions from "@ocean/provider-core/server/McpProviderSessions";
import { expandHomePath } from "@ocean/provider-core/server/pathExpansion";
import * as ProviderEventLoggers from "@ocean/provider-core/server/ProviderEventLoggers";
import type * as ProviderHost from "@ocean/provider-core/server/ProviderHost";
import {
  AUTH_PROBE_TIMEOUT_MS,
  buildServerProvider,
  isCommandMissingCause,
  parseCliVersionResult,
  providerModelsFromSettings,
  providerProbeEnvironment,
  resolveProviderProbeTimeoutMs,
  spawnAndCollect,
  type ProviderProbeResult,
  type ServerProviderDraft,
} from "@ocean/provider-core/server/snapshotProbe";
import {
  haveProviderSnapshotSettingsChanged,
  makeProviderSnapshotSettingsSource,
  type ProviderSnapshotSettings,
} from "@ocean/provider-core/server/snapshotSettings";
import type { ProviderTextGeneration } from "@ocean/provider-core/server/textGeneration";
import * as HostProcess from "@ocean/shared/HostProcess";
import { createModelCapabilities } from "@ocean/shared/model";
import { resolveSelfInvocation } from "@ocean/shared/nodeRuntime";
import { resolveSpawnCommand } from "@ocean/shared/shell";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import type * as EffectAcpSchema from "effect-acp/compat";
import * as EffectAcpErrors from "effect-acp/errors";

export const DEEPSEEK_DRIVER_KIND = ProviderDriverKind.make("deepseek");
export const DEEPSEEK_ACP_ARGS = ["--profile", "acp"] as const;
const DEEPSEEK_API_KEY_ENV = "DEEPSEEK_API_KEY";
const DEEPSEEK_DEFAULT_MODEL_SLUG = "default";
const VERSION_PROBE_TIMEOUT_MS = 10_000;
const EMPTY_CAPABILITIES: ModelCapabilities = createModelCapabilities({ optionDescriptors: [] });
const decodeDeepSeekSettings = Schema.decodeSync(DeepSeekSettings);
const DEFAULT_DEEPSEEK_SETTINGS = decodeDeepSeekSettings({});

const DEEPSEEK_PRESENTATION = {
  displayName: "DeepSeek",
  showInteractionModeToggle: false,
} as const;

const DEEPSEEK_BUILT_IN_MODELS: ReadonlyArray<ServerProviderModel> = [
  {
    slug: DEEPSEEK_DEFAULT_MODEL_SLUG,
    name: "DeepSeek default",
    isCustom: false,
    isDefault: true,
    capabilities: EMPTY_CAPABILITIES,
  },
];

const MAINTENANCE = makeManualOnlyProviderMaintenanceCapabilities({
  provider: DEEPSEEK_DRIVER_KIND,
  packageName: "@deepseek-ai/dsh",
});

const DeepSeekProviderCapabilitiesV2 = {
  ...AcpProviderCapabilitiesV2,
  sessions: {
    ...AcpProviderCapabilitiesV2.sessions,
    supportsModelSwitchInSession: true,
  },
  tools: {
    ...AcpProviderCapabilitiesV2.tools,
    supportsMcpTools: true,
  },
} satisfies OrchestrationV2ProviderCapabilities;

const unsupportedTextGeneration: ProviderTextGeneration = (() => {
  const unsupported = (operation: string) =>
    Effect.fail(
      new TextGenerationError({
        operation,
        detail: "DeepSeek does not provide application text generation.",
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

type DeepSeekAcpRuntimeSettings = Pick<DeepSeekSettings, "binaryPath">;

export function buildDeepSeekAcpSpawnInput(
  settings: DeepSeekAcpRuntimeSettings | null | undefined,
  cwd: string,
  environment?: NodeJS.ProcessEnv,
): AcpSessionRuntime.AcpSpawnInput {
  return {
    command: settings?.binaryPath?.trim() || "dsh",
    args: [...DEEPSEEK_ACP_ARGS],
    cwd,
    ...(environment === undefined ? {} : { env: environment }),
  };
}

/**
 * DeepSeek Harness (`dsh --profile acp`) persists `session/new` before any prompt
 * and does not advertise `session/delete`. Redirect status probes to a scoped temp dir.
 */
export const isolateDeepSeekProbeHistory = Effect.fn("DeepSeekDriver.isolateDeepSeekProbeHistory")(
  function* (spawn: AcpSessionRuntime.AcpSpawnInput) {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const directory = yield* fs.makeTempDirectoryScoped({ prefix: "t3-dsh-acp-probe-" });
    const patchPath = path.join(directory, "probe.json");
    const patch = JSON.stringify([
      { id: "session-persistence-jsonl", config: { root: path.join(directory, "sessions") } },
      { id: "session-projection-cache", disabled: true },
    ]);
    yield* fs.writeFileString(patchPath, patch);
    return {
      ...spawn,
      args: [...spawn.args, "--patch", patchPath],
    };
  },
);

function flattenSelectOptionChoices(
  options: ReadonlyArray<
    EffectAcpSchema.SessionConfigSelectOption | EffectAcpSchema.SessionConfigSelectGroup
  >,
): ReadonlyArray<{ readonly value: string; readonly name: string }> {
  const choices: Array<{ readonly value: string; readonly name: string }> = [];
  for (const entry of options) {
    if ("options" in entry && Array.isArray(entry.options)) {
      for (const option of entry.options) {
        if (option.value.trim().length > 0) {
          choices.push({ value: option.value.trim(), name: option.name.trim() || option.value });
        }
      }
    } else if ("value" in entry && entry.value.trim().length > 0) {
      choices.push({ value: entry.value.trim(), name: entry.name.trim() || entry.value });
    }
  }
  return choices;
}

export function extractDeepSeekModels(
  configOptions: ReadonlyArray<EffectAcpSchema.SessionConfigOption> | null | undefined,
  modelState: EffectAcpSchema.SessionModelState | null | undefined,
): ReadonlyArray<ServerProviderModel> | undefined {
  const modelOption = findModelConfigOption(configOptions);
  const fromConfigOption =
    modelOption && "options" in modelOption && Array.isArray(modelOption.options)
      ? {
          currentId:
            typeof modelOption.currentValue === "string"
              ? modelOption.currentValue.trim()
              : undefined,
          choices: flattenSelectOptionChoices(modelOption.options),
        }
      : undefined;
  const fromModelState =
    modelState && modelState.availableModels.length > 0
      ? {
          currentId: modelState.currentModelId.trim() || undefined,
          choices: modelState.availableModels.map((model) => ({
            value: model.modelId.trim(),
            name: model.name.trim() || model.modelId.trim(),
          })),
        }
      : undefined;

  const source =
    fromConfigOption && fromConfigOption.choices.length > 0 ? fromConfigOption : fromModelState;
  if (!source || source.choices.length === 0) return undefined;

  const listedDefault = source.currentId
    ? source.choices.find((choice) => choice.value === source.currentId)
    : undefined;
  const defaultModel: ServerProviderModel = {
    slug: DEEPSEEK_DEFAULT_MODEL_SLUG,
    name: listedDefault ? listedDefault.name : "DeepSeek default",
    ...(listedDefault ? { aliases: [listedDefault.value] } : {}),
    isCustom: false,
    isDefault: true,
    capabilities: EMPTY_CAPABILITIES,
  };
  const models: Array<ServerProviderModel> = source.choices.map((choice) =>
    choice === listedDefault
      ? defaultModel
      : {
          slug: choice.value,
          name: choice.name,
          isCustom: false,
          capabilities: EMPTY_CAPABILITIES,
        },
  );
  return models.includes(defaultModel) ? models : [defaultModel, ...models];
}

function deepSeekModels(
  settings: DeepSeekSettings,
  listed: ReadonlyArray<ServerProviderModel> = DEEPSEEK_BUILT_IN_MODELS,
) {
  return providerModelsFromSettings(listed, settings.customModels, EMPTY_CAPABILITIES);
}

function buildDeepSeekSnapshot(
  settings: DeepSeekSettings,
  checkedAt: string,
  probe: ProviderProbeResult,
  listed?: ReadonlyArray<ServerProviderModel>,
) {
  return buildServerProvider({
    driver: DEEPSEEK_DRIVER_KIND,
    presentation: DEEPSEEK_PRESENTATION,
    enabled: settings.enabled,
    checkedAt,
    models: deepSeekModels(settings, listed),
    probe,
  });
}

export const buildInitialDeepSeekProviderSnapshot = Effect.fn(
  "DeepSeekDriver.buildInitialDeepSeekProviderSnapshot",
)(function* (settings: DeepSeekSettings): Effect.fn.Return<ServerProviderDraft> {
  const now = yield* DateTime.now;
  return buildDeepSeekSnapshot(settings, DateTime.formatIso(now), {
    installed: settings.enabled,
    version: null,
    status: "warning",
    auth: { status: "unknown" },
    message: settings.enabled
      ? "Checking DeepSeek Harness (`dsh`) availability..."
      : "DeepSeek is disabled in Ocean settings.",
  });
});

const runDeepSeekCli = Effect.fn("DeepSeekDriver.runDeepSeekCli")(function* (
  settings: DeepSeekSettings,
  args: ReadonlyArray<string>,
  environment: NodeJS.ProcessEnv,
) {
  const command = settings.binaryPath?.trim() || "dsh";
  const spawnCommand = yield* resolveSpawnCommand(command, args, { env: environment });
  return yield* spawnAndCollect(
    command,
    ChildProcess.make(spawnCommand.command, spawnCommand.args, {
      env: environment,
      shell: spawnCommand.shell,
    }),
  );
});

const AUTH_ERROR_PATTERN =
  /auth(?:enticat|oriz)?|unauth|api[_\s-]?key|not signed in|sign in|login|401|credential/i;

function isAcpRequestError(cause: unknown): cause is EffectAcpErrors.AcpRequestError {
  return cause instanceof EffectAcpErrors.AcpRequestError;
}

export function isDeepSeekAuthError(cause: unknown): boolean {
  if (
    typeof cause === "object" &&
    cause !== null &&
    "_tag" in cause &&
    cause._tag === "AcpAuthRequiredError"
  ) {
    return true;
  }
  if (isAcpRequestError(cause)) {
    return cause.code === -32000 || AUTH_ERROR_PATTERN.test(cause.errorMessage);
  }
  const message = cause instanceof Error ? cause.message : typeof cause === "string" ? cause : "";
  return AUTH_ERROR_PATTERN.test(message);
}

const probeDeepSeekAcpSession = Effect.fn("DeepSeekDriver.probeDeepSeekAcpSession")(function* (
  settings: DeepSeekSettings,
  environment: NodeJS.ProcessEnv,
) {
  const cwd = yield* HostProcess.WorkingDirectory;
  const baseSpawn = buildDeepSeekAcpSpawnInput(settings, cwd, environment);
  const isolatedSpawn = yield* isolateDeepSeekProbeHistory(baseSpawn);
  const context = yield* Layer.build(
    AcpSessionRuntime.layer({
      spawn: isolatedSpawn,
      cwd,
      clientInfo: { name: "t3-code-provider-probe", version: "0.0.0" },
      authenticateOnAuthRequired: false,
    }),
  );
  const runtime = yield* Effect.service(AcpSessionRuntime.AcpSessionRuntime).pipe(
    Effect.provide(context),
  );
  const started = yield* runtime.start();
  return extractDeepSeekModels(
    started.sessionSetupResult.configOptions,
    started.sessionSetupResult.models,
  );
}, Effect.scoped);

export interface CheckDeepSeekStatusOptions {
  readonly probeAcp?: (
    settings: DeepSeekSettings,
    environment: NodeJS.ProcessEnv,
  ) => Effect.Effect<
    ReadonlyArray<ServerProviderModel> | undefined,
    unknown,
    | ChildProcessSpawner.ChildProcessSpawner
    | SecureRandom.SecureRandom
    | FileSystem.FileSystem
    | Path.Path
  >;
}

export const checkDeepSeekProviderStatus = Effect.fn("DeepSeekDriver.checkDeepSeekProviderStatus")(
  function* (
    settings: DeepSeekSettings,
    environment: NodeJS.ProcessEnv,
    options?: CheckDeepSeekStatusOptions,
  ): Effect.fn.Return<
    ServerProviderDraft,
    never,
    | ChildProcessSpawner.ChildProcessSpawner
    | SecureRandom.SecureRandom
    | FileSystem.FileSystem
    | Path.Path
  > {
    const checkedAt = DateTime.formatIso(yield* DateTime.now);
    if (!settings.enabled) {
      return buildDeepSeekSnapshot(settings, checkedAt, {
        installed: false,
        version: null,
        status: "warning",
        auth: { status: "unknown" },
        message: "DeepSeek is disabled in Ocean settings.",
      });
    }

    const probeEnvironment = providerProbeEnvironment(environment);
    const versionResult = yield* runDeepSeekCli(settings, ["--version"], probeEnvironment).pipe(
      Effect.timeoutOption(
        resolveProviderProbeTimeoutMs("deepseek", VERSION_PROBE_TIMEOUT_MS, environment),
      ),
      Effect.result,
    );
    if (Result.isFailure(versionResult) || Option.isNone(versionResult.success)) {
      const missing =
        Result.isFailure(versionResult) && isCommandMissingCause(versionResult.failure);
      return buildDeepSeekSnapshot(settings, checkedAt, {
        installed: !missing,
        version: null,
        status: "error",
        auth: { status: "unknown" },
        message: missing
          ? "DeepSeek Harness (`dsh`) is not installed or not on PATH. Install it with `npm i -g @deepseek-ai/dsh`."
          : "Failed to run `dsh --version`.",
      });
    }

    const versionOutput = versionResult.success.value;
    const version = parseCliVersionResult(versionOutput);
    if (versionOutput.code !== 0) {
      return buildDeepSeekSnapshot(settings, checkedAt, {
        installed: true,
        version,
        status: "error",
        auth: { status: "unknown" },
        message: "DeepSeek Harness (`dsh`) is installed but failed to run.",
      });
    }

    const hasApiKey = Boolean(environment[DEEPSEEK_API_KEY_ENV]?.trim());
    const apiKeyAuth: ServerProviderAuth = {
      status: "authenticated",
      type: "api_key",
      label: "DeepSeek API key",
    };

    const probeAcp = options?.probeAcp ?? probeDeepSeekAcpSession;
    const acpProbeResult = yield* probeAcp(settings, probeEnvironment).pipe(
      Effect.timeoutOption(
        resolveProviderProbeTimeoutMs("deepseek", AUTH_PROBE_TIMEOUT_MS, environment),
      ),
      Effect.result,
    );

    if (Result.isSuccess(acpProbeResult) && Option.isSome(acpProbeResult.success)) {
      return buildDeepSeekSnapshot(
        settings,
        checkedAt,
        {
          installed: true,
          version,
          status: "ready",
          auth: hasApiKey ? apiKeyAuth : { status: "authenticated", label: "DeepSeek account" },
        },
        acpProbeResult.success.value,
      );
    }

    if (Result.isFailure(acpProbeResult) && isDeepSeekAuthError(acpProbeResult.failure)) {
      return buildDeepSeekSnapshot(settings, checkedAt, {
        installed: true,
        version,
        status: "error",
        auth: { status: "unauthenticated" },
        message:
          "DeepSeek Harness is installed but not signed in. Run `dsh web` or set DEEPSEEK_API_KEY.",
      });
    }

    if (hasApiKey) {
      return buildDeepSeekSnapshot(settings, checkedAt, {
        installed: true,
        version,
        status: "ready",
        auth: apiKeyAuth,
      });
    }

    return buildDeepSeekSnapshot(settings, checkedAt, {
      installed: true,
      version,
      status: "warning",
      auth: { status: "unknown" },
      message:
        "DeepSeek Harness is installed, but Ocean could not verify sign-in. Run `dsh web` or set DEEPSEEK_API_KEY.",
    });
  },
);

const makeDeepSeekAcpRuntime = Effect.fn("DeepSeekDriver.makeDeepSeekAcpRuntime")(
  function* (input: {
    readonly settings: DeepSeekAcpRuntimeSettings | null | undefined;
    readonly environment?: NodeJS.ProcessEnv;
    readonly cwd: string;
    readonly clientInfo?: AcpSessionRuntime.AcpSessionRuntimeOptions["clientInfo"];
  }): Effect.fn.Return<
    AcpSessionRuntime.AcpSessionRuntime["Service"],
    EffectAcpErrors.AcpError,
    ChildProcessSpawner.ChildProcessSpawner | SecureRandom.SecureRandom | Scope.Scope
  > {
    const { settings, environment, ...runtimeOptions } = input;
    const context = yield* Layer.build(
      AcpSessionRuntime.layer({
        ...runtimeOptions,
        spawn: buildDeepSeekAcpSpawnInput(settings, input.cwd, environment),
      }),
    );
    return yield* Effect.service(AcpSessionRuntime.AcpSessionRuntime).pipe(Effect.provide(context));
  },
);

function makeDeepSeekAcpAdapterFlavor(options: {
  readonly settings: DeepSeekSettings;
  readonly environment: NodeJS.ProcessEnv;
}): AcpAdapterV2Flavor {
  return {
    driver: DEEPSEEK_DRIVER_KIND,
    runtimeHarness: "DeepSeek",
    capabilities: DeepSeekProviderCapabilitiesV2,
    makeRuntime: (input: AcpAdapterV2RuntimeInput) => {
      const { runtimePolicy: _runtimePolicy, processEnvironment, ...runtimeInput } = input;
      return makeDeepSeekAcpRuntime({
        ...runtimeInput,
        settings: options.settings,
        environment: { ...options.environment, ...processEnvironment },
      });
    },
    promptFailure: (cause: unknown) =>
      makeProviderFailure({
        cause,
        ...(isAcpRequestError(cause)
          ? { message: cause.errorMessage, code: String(cause.code) }
          : {}),
        class: "provider_error",
      }),
    requiresSignIn: isDeepSeekAuthError,
  };
}

export type DeepSeekAdapterV2DriverEnv =
  | ChildProcessSpawner.ChildProcessSpawner
  | SecureRandom.SecureRandom
  | FileSystem.FileSystem
  | IdAllocator.IdAllocatorV2
  | Path.Path
  | McpProviderSessions.McpProviderSessions
  | ProviderEventLoggers.ProviderEventLoggers
  | ProviderHost.ProviderHost;

const DeepSeekAdapterV2Driver: ProviderAdapterDriver<DeepSeekSettings, DeepSeekAdapterV2DriverEnv> =
  {
    driverKind: DEEPSEEK_DRIVER_KIND,
    configSchema: DeepSeekSettings,
    defaultConfig: (): DeepSeekSettings => DEFAULT_DEEPSEEK_SETTINGS,
    create: Effect.fn("DeepSeekAdapterV2Driver.create")(
      function* (input: ProviderAdapterDriverCreateInput<DeepSeekSettings>) {
        const hostEnvironment = yield* HostProcess.Environment;
        const selfInvocation = yield* resolveSelfInvocation();
        const providerEventLoggers = yield* ProviderEventLoggers.ProviderEventLoggers;
        const makeNativeLogger = yield* makeAcpNativeLoggerFactory();
        const environment = yield* mergeProviderInstanceEnvironment(
          input.environment,
          hostEnvironment,
        );
        return yield* makeAcpAdapterV2({
          instanceId: input.instanceId,
          flavor: makeDeepSeekAcpAdapterFlavor({
            settings: { ...input.config, enabled: input.enabled },
            environment,
          }),
          selfInvocation,
          nativeLogging: (threadId) =>
            makeNativeLogger({
              nativeEventLogger: providerEventLoggers.native,
              provider: DEEPSEEK_DRIVER_KIND,
              threadId,
            }),
        });
      },
      (effect, input) =>
        effect.pipe(
          Effect.mapError(
            (cause) =>
              new ProviderAdapterDriverCreateError({
                driver: DEEPSEEK_DRIVER_KIND,
                instanceId: input.instanceId,
                detail: "Failed to create DeepSeek ACP adapter.",
                cause,
              }),
          ),
        ),
    ),
  };

export type DeepSeekDriverEnv = DeepSeekAdapterV2DriverEnv;

export const DeepSeekDriver: ProviderDriver<DeepSeekSettings, DeepSeekDriverEnv> = {
  driverKind: DEEPSEEK_DRIVER_KIND,
  metadata: {
    displayName: "DeepSeek",
    supportsMultipleInstances: true,
  },
  configSchema: DeepSeekSettings,
  defaultConfig: (): DeepSeekSettings => decodeDeepSeekSettings({}),
  create: Effect.fn("DeepSeekDriver.create")(function* ({
    instanceId,
    displayName,
    accentColor,
    environment,
    enabled,
    config,
  }) {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const crypto = yield* SecureRandom.SecureRandom;
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const processEnv = yield* mergeProviderInstanceEnvironment(
      environment,
      yield* HostProcess.Environment,
    );
    const continuationIdentity = defaultProviderContinuationIdentity({
      driverKind: DEEPSEEK_DRIVER_KIND,
      instanceId,
    });
    const stampIdentity = withInstanceIdentity({
      instanceId,
      driverKind: DEEPSEEK_DRIVER_KIND,
      displayName,
      accentColor,
      continuationGroupKey: continuationIdentity.continuationKey,
    });
    const effectiveConfig = {
      ...config,
      enabled,
      binaryPath: expandHomePath(config.binaryPath, yield* HostProcess.HomeDirectory),
    } satisfies DeepSeekSettings;
    const snapshotSettings = yield* makeProviderSnapshotSettingsSource(effectiveConfig);
    const snapshot = yield* makeManagedServerProvider<ProviderSnapshotSettings<DeepSeekSettings>>({
      resolveMaintenance: () => Effect.succeed(MAINTENANCE),
      getSettings: snapshotSettings.getSettings,
      streamSettings: snapshotSettings.streamSettings,
      haveSettingsChanged: haveProviderSnapshotSettingsChanged,
      initialSnapshot: (settings) =>
        buildInitialDeepSeekProviderSnapshot(settings.provider).pipe(Effect.map(stampIdentity)),
      checkProvider: checkDeepSeekProviderStatus(effectiveConfig, processEnv).pipe(
        Effect.map(stampIdentity),
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
        Effect.provideService(SecureRandom.SecureRandom, crypto),
        Effect.provideService(FileSystem.FileSystem, fs),
        Effect.provideService(Path.Path, path),
      ),
    }).pipe(
      Effect.mapError(
        (cause) =>
          new ProviderDriverError({
            driver: DEEPSEEK_DRIVER_KIND,
            instanceId,
            detail: "Failed to build DeepSeek snapshot.",
            cause,
          }),
      ),
    );

    const orchestrationAdapter = yield* DeepSeekAdapterV2Driver.create({
      instanceId,
      displayName,
      accentColor,
      environment,
      enabled,
      config: effectiveConfig,
    }).pipe(
      Effect.mapError(
        (cause) =>
          new ProviderDriverError({
            driver: DEEPSEEK_DRIVER_KIND,
            instanceId,
            detail: "Failed to build DeepSeek orchestration adapter.",
            cause,
          }),
      ),
    );

    return {
      instanceId,
      driverKind: DEEPSEEK_DRIVER_KIND,
      continuationIdentity,
      displayName,
      accentColor,
      snapshot,
      orchestrationAdapter,
      textGeneration: unsupportedTextGeneration,
    } satisfies ProviderInstance;
  }),
};
