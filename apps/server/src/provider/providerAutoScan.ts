import {
  CURATED_OTHER_AI_SUBS,
  defaultInstanceIdForDriver,
  isManagedDriverAllowed,
  ProviderDriverKind,
  type CuratedAcpRegistryOtherAiSub,
  type ManagedPolicySummary,
  type ProviderInstanceConfig,
  type ProviderInstanceId,
  resolveProviderInstanceEnabled,
} from "@ocean/contracts";
import * as HostProcess from "@ocean/shared/HostProcess";
import { appendKnownCliDirsToPath, resolveCommandPath } from "@ocean/shared/shell";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";

import * as ServerSettings from "../serverSettings.ts";
import * as AntigravityInstallation from "./AntigravityInstallation.ts";

export interface ProviderAutoScanTarget {
  readonly kind: "driver";
  readonly driver: ProviderDriverKind;
  readonly commands: ReadonlyArray<string>;
}

export interface CuratedAcpAutoScanTarget {
  readonly kind: "acpRegistry";
  readonly entry: CuratedAcpRegistryOtherAiSub;
  readonly commands: ReadonlyArray<string>;
}

export type AutoScanTarget = ProviderAutoScanTarget | CuratedAcpAutoScanTarget;

/**
 * Built-in addable drivers that default to disabled until installed on the host.
 * Legacy/hidden drivers (cursor, fx) are never auto-enabled.
 */
export const AUTO_SCAN_TARGETS: ReadonlyArray<ProviderAutoScanTarget> = [
  { kind: "driver", driver: ProviderDriverKind.make("grok"), commands: ["grok"] },
  { kind: "driver", driver: ProviderDriverKind.make("opencode"), commands: ["opencode"] },
  { kind: "driver", driver: ProviderDriverKind.make("antigravity"), commands: ["agy"] },
  { kind: "driver", driver: ProviderDriverKind.make("kiro"), commands: ["kiro-cli"] },
  { kind: "driver", driver: ProviderDriverKind.make("deepseek"), commands: ["dsh"] },
  { kind: "driver", driver: ProviderDriverKind.make("muse"), commands: ["muse"] },
  { kind: "driver", driver: ProviderDriverKind.make("pi"), commands: ["pi"] },
];

export const CURATED_ACP_AUTO_SCAN_TARGETS: ReadonlyArray<CuratedAcpAutoScanTarget> =
  CURATED_OTHER_AI_SUBS.filter(
    (entry): entry is CuratedAcpRegistryOtherAiSub => entry.kind === "acpRegistry",
  ).map((entry) => ({
    kind: "acpRegistry",
    entry,
    commands: entry.binaryNames,
  }));

export interface AutoEnableSelection {
  readonly instanceId: ProviderInstanceId;
  readonly instance: ProviderInstanceConfig;
}

export interface DiscoveredCuratedAcpSub {
  readonly entry: CuratedAcpRegistryOtherAiSub;
  readonly matchedCommand: string;
}

function hasConfiguredRegistryAgent(
  existingInstances: Readonly<Record<string, ProviderInstanceConfig>>,
  registryAgentId: string,
): boolean {
  return Object.values(existingInstances).some((instance) => {
    if (
      instance.driver !== "acpRegistry" ||
      typeof instance.config !== "object" ||
      instance.config === null
    ) {
      return false;
    }
    const config = instance.config as { readonly agentId?: unknown; readonly source?: unknown };
    return config.source !== "local" && config.agentId === registryAgentId;
  });
}

/**
 * Picks discovered drivers and curated ACP vendor CLIs to auto-enable without overriding
 * explicit user config (including `enabled: false`) or administrator allow-lists.
 */
export function selectAutoEnableProviders(input: {
  readonly discoveredDrivers: ReadonlyArray<ProviderDriverKind>;
  readonly discoveredCuratedAcp?: ReadonlyArray<DiscoveredCuratedAcpSub>;
  readonly existingInstances: Readonly<Record<string, ProviderInstanceConfig>>;
  readonly managedPolicy?: ManagedPolicySummary | undefined;
}): ReadonlyArray<AutoEnableSelection> {
  const selections: AutoEnableSelection[] = [];
  const seenDrivers = new Set<string>();
  for (const driver of input.discoveredDrivers) {
    if (seenDrivers.has(driver)) continue;
    seenDrivers.add(driver);
    if (!isManagedDriverAllowed(input.managedPolicy, driver)) continue;
    const instanceId = defaultInstanceIdForDriver(driver);
    if (input.existingInstances[instanceId] !== undefined) continue;
    if (resolveProviderInstanceEnabled({ driver })) continue;
    selections.push({
      instanceId,
      instance: { driver, enabled: true },
    });
  }

  const seenCurated = new Set<string>();
  for (const discovered of input.discoveredCuratedAcp ?? []) {
    const { entry, matchedCommand } = discovered;
    if (seenCurated.has(entry.registryAgentId)) continue;
    seenCurated.add(entry.registryAgentId);
    if (!isManagedDriverAllowed(input.managedPolicy, entry.driver)) continue;
    if (input.existingInstances[entry.defaultInstanceId] !== undefined) continue;
    if (hasConfiguredRegistryAgent(input.existingInstances, entry.registryAgentId)) continue;
    const useCommandPath = entry.acpCompatibleBinaryNames?.includes(matchedCommand) === true;
    selections.push({
      instanceId: entry.defaultInstanceId,
      instance: {
        driver: entry.driver,
        enabled: true,
        displayName: entry.label,
        config: {
          agentId: entry.registryAgentId,
          distribution: "auto",
          registryIconUrl: entry.iconUrl,
          ...(useCommandPath ? { commandPath: matchedCommand } : {}),
        },
      },
    });
  }
  return selections;
}

const findInstalledCommand = Effect.fn("providerAutoScan.findInstalledCommand")(function* (
  commands: ReadonlyArray<string>,
  env: NodeJS.ProcessEnv,
) {
  for (const command of commands) {
    const resolved = yield* resolveCommandPath(command, { env });
    if (resolved !== null) return command;
  }
  return null;
});

const isDriverTargetInstalled = Effect.fn("providerAutoScan.isDriverTargetInstalled")(function* (
  target: ProviderAutoScanTarget,
  env: NodeJS.ProcessEnv,
) {
  if ((yield* findInstalledCommand(target.commands, env)) !== null) return true;
  if (target.driver === "antigravity") {
    const installation = yield* Effect.serviceOption(
      AntigravityInstallation.AntigravityInstallation,
    );
    if (Option.isSome(installation)) {
      const resolved = yield* installation.value.resolve().pipe(
        Effect.as(true),
        Effect.orElseSucceed(() => false),
      );
      if (resolved) return true;
    }
  }
  return false;
});

/**
 * Scans known CLI directories beyond PATH and auto-enables any newly discovered
 * unconfigured providers and curated vendor CLIs. Respects explicit user disables and managed policy.
 */
export const scanAndAutoEnableInstalledProviders = Effect.fn(
  "providerAutoScan.scanAndAutoEnableInstalledProviders",
)(function* (options?: {
  readonly onlyIfUnconfigured?: boolean;
}): Effect.fn.Return<
  ReadonlyArray<ProviderInstanceId>,
  never,
  ServerSettings.ServerSettingsService | FileSystem.FileSystem | Path.Path
> {
  const platform = yield* HostProcess.Platform;
  const env = yield* HostProcess.Environment;
  appendKnownCliDirsToPath(env, platform);

  const serverSettings = yield* ServerSettings.ServerSettingsService;
  const settings = yield* serverSettings.getSettings.pipe(Effect.orElseSucceed(() => null));
  if (settings === null) return [];
  if (options?.onlyIfUnconfigured === true && Object.keys(settings.providerInstances).length > 0) {
    return [];
  }

  const [driverProbeResults, curatedAcpProbeResults] = yield* Effect.all(
    [
      Effect.forEach(
        AUTO_SCAN_TARGETS,
        (target) =>
          isDriverTargetInstalled(target, env).pipe(
            Effect.map((installed) => (installed ? target.driver : null)),
          ),
        { concurrency: "unbounded" },
      ),
      Effect.forEach(
        CURATED_ACP_AUTO_SCAN_TARGETS,
        (target) =>
          findInstalledCommand(target.commands, env).pipe(
            Effect.map((matchedCommand) =>
              matchedCommand ? { entry: target.entry, matchedCommand } : null,
            ),
          ),
        { concurrency: "unbounded" },
      ),
    ],
    { concurrency: "unbounded" },
  );

  const discoveredDrivers = driverProbeResults.filter(
    (driver): driver is ProviderDriverKind => driver !== null,
  );
  const discoveredCuratedAcp = curatedAcpProbeResults.filter(
    (entry): entry is DiscoveredCuratedAcpSub => entry !== null,
  );
  const toEnable = selectAutoEnableProviders({
    discoveredDrivers,
    discoveredCuratedAcp,
    existingInstances: settings.providerInstances,
    managedPolicy: serverSettings.managedPolicy,
  });

  const enabledIds: ProviderInstanceId[] = [];
  for (const selection of toEnable) {
    const ok = yield* serverSettings
      .updateProviderInstance({
        operation: "upsert",
        instanceId: selection.instanceId,
        instance: selection.instance,
      })
      .pipe(
        Effect.as(true),
        Effect.catchCause(() => Effect.succeed(false)),
      );
    if (ok) enabledIds.push(selection.instanceId);
  }
  return enabledIds;
});
