import {
  defaultInstanceIdForDriver,
  isManagedDriverAllowed,
  ProviderDriverKind,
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
  readonly driver: ProviderDriverKind;
  readonly commands: ReadonlyArray<string>;
}

/**
 * Built-in addable providers that default to disabled until installed on the host.
 * Legacy/hidden drivers (cursor, fx, acpRegistry) are never auto-enabled.
 */
export const AUTO_SCAN_TARGETS: ReadonlyArray<ProviderAutoScanTarget> = [
  { driver: ProviderDriverKind.make("grok"), commands: ["grok"] },
  { driver: ProviderDriverKind.make("opencode"), commands: ["opencode"] },
  { driver: ProviderDriverKind.make("antigravity"), commands: ["agy"] },
  { driver: ProviderDriverKind.make("kiro"), commands: ["kiro-cli"] },
  { driver: ProviderDriverKind.make("deepseek"), commands: ["dsh"] },
  { driver: ProviderDriverKind.make("muse"), commands: ["muse"] },
  { driver: ProviderDriverKind.make("pi"), commands: ["pi"] },
];

export interface AutoEnableSelection {
  readonly instanceId: ProviderInstanceId;
  readonly instance: ProviderInstanceConfig;
}

/**
 * Picks discovered drivers to auto-enable without overriding explicit user config
 * (including `enabled: false`) or administrator allow-lists.
 */
export function selectAutoEnableProviders(input: {
  readonly discoveredDrivers: ReadonlyArray<ProviderDriverKind>;
  readonly existingInstances: Readonly<Record<string, ProviderInstanceConfig>>;
  readonly managedPolicy?: ManagedPolicySummary | undefined;
}): ReadonlyArray<AutoEnableSelection> {
  const selections: AutoEnableSelection[] = [];
  const seen = new Set<string>();
  for (const driver of input.discoveredDrivers) {
    if (seen.has(driver)) continue;
    seen.add(driver);
    if (!isManagedDriverAllowed(input.managedPolicy, driver)) continue;
    const instanceId = defaultInstanceIdForDriver(driver);
    if (input.existingInstances[instanceId] !== undefined) continue;
    if (resolveProviderInstanceEnabled({ driver })) continue;
    selections.push({
      instanceId,
      instance: { driver, enabled: true },
    });
  }
  return selections;
}

const isTargetInstalled = Effect.fn("providerAutoScan.isTargetInstalled")(function* (
  target: ProviderAutoScanTarget,
  env: NodeJS.ProcessEnv,
) {
  for (const command of target.commands) {
    const resolved = yield* resolveCommandPath(command, { env });
    if (resolved !== null) return true;
  }
  if (target.driver === "antigravity") {
    const installation = yield* Effect.serviceOption(
      AntigravityInstallation.AntigravityInstallation,
    );
    if (Option.isSome(installation)) {
      const resolved = yield* installation.value
        .resolve()
        .pipe(Effect.orElseSucceed(() => Option.none()));
      if (Option.isSome(resolved)) return true;
    }
  }
  return false;
});

/**
 * Scans known CLI directories beyond PATH and auto-enables any newly discovered
 * unconfigured providers. Respects explicit user disables and managed policy.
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

  const probeResults = yield* Effect.forEach(
    AUTO_SCAN_TARGETS,
    (target) =>
      isTargetInstalled(target, env).pipe(
        Effect.map((installed) => (installed ? target.driver : null)),
      ),
    { concurrency: "unbounded" },
  );
  const discoveredDrivers = probeResults.filter(
    (driver): driver is ProviderDriverKind => driver !== null,
  );
  const toEnable = selectAutoEnableProviders({
    discoveredDrivers,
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
