import type { EnvironmentConnectionPhase } from "@ocean/client-runtime/connection";
import {
  deriveAvailableInstanceId,
  deriveInstanceId,
} from "@ocean/client-runtime/provider-instance-ids";
import {
  AuthProvidersManageScope,
  defaultInstanceIdForDriver,
  type EnvironmentId,
  type ProjectId,
  type ProjectSettingsOverrides,
  ProviderDriverKind,
  type ProviderInstanceConfig,
  ProviderInstanceId,
  resolveProviderInstanceEnabled,
  sessionGrantsScope,
  type ServerSettings,
  type SessionGrantInput,
} from "@ocean/contracts";

export interface ProviderEnvironmentOptionLike {
  readonly environmentId: EnvironmentId;
  readonly label: string;
}

export function isProviderSettingsEnvironmentAvailable(input: {
  readonly connectionPhase: EnvironmentConnectionPhase;
  readonly hasServerConfig: boolean;
}): boolean {
  return input.connectionPhase === "connected" && input.hasServerConfig;
}

export function buildProviderEnvironmentOptions<T extends ProviderEnvironmentOptionLike>(
  environments: ReadonlyArray<T>,
  primaryEnvironmentId: EnvironmentId | null,
  environmentIds?: readonly EnvironmentId[],
): ReadonlyArray<T> {
  const allowed = environmentIds ? new Set(environmentIds) : null;
  return environments
    .filter((environment) => !allowed || allowed.has(environment.environmentId))
    .toSorted((left, right) => {
      const leftIsPrimary = left.environmentId === primaryEnvironmentId;
      const rightIsPrimary = right.environmentId === primaryEnvironmentId;
      if (leftIsPrimary !== rightIsPrimary) {
        return leftIsPrimary ? -1 : 1;
      }
      return (
        left.label.localeCompare(right.label) ||
        String(left.environmentId).localeCompare(String(right.environmentId))
      );
    });
}

export function resolveSelectedProviderEnvironmentId(
  environments: ReadonlyArray<ProviderEnvironmentOptionLike>,
  selectedEnvironmentId: EnvironmentId | null,
  primaryEnvironmentId: EnvironmentId | null,
): EnvironmentId | null {
  if (
    selectedEnvironmentId !== null &&
    environments.some((environment) => environment.environmentId === selectedEnvironmentId)
  ) {
    return selectedEnvironmentId;
  }
  if (
    primaryEnvironmentId !== null &&
    environments.some((environment) => environment.environmentId === primaryEnvironmentId)
  ) {
    return primaryEnvironmentId;
  }
  return environments[0]?.environmentId ?? null;
}

export type ProviderEnvironmentAccess =
  | { readonly kind: "editable" }
  | { readonly kind: "loading"; readonly reason: "config" | "permissions" }
  | { readonly kind: "read-only" }
  | { readonly kind: "unavailable" }
  | { readonly kind: "error" };

export type ProviderOperateAccess = "granted" | "denied" | "pending";

export function resolveRemoteOperateAccess(input: {
  readonly session: SessionGrantInput | null;
  readonly isPending: boolean;
  readonly hasError: boolean;
}): ProviderOperateAccess {
  if (input.hasError) return "denied";
  if (input.session === null) return input.isPending ? "pending" : "denied";
  return sessionGrantsScope(input.session, AuthProvidersManageScope) ? "granted" : "denied";
}

/** Send providerInstances even when empty; omission preserves the stored map for older clients. */

export function buildProviderInstanceOverridePatch(
  settings: Pick<ServerSettings, "projectSettingsOverrides">,
  projectIds: readonly ProjectId[],
  instanceId: ProviderInstanceId,
  value: boolean | undefined,
): Record<ProjectId, ProjectSettingsOverrides | null> {
  const patch: Record<ProjectId, ProjectSettingsOverrides | null> = {};
  for (const projectId of projectIds) {
    const current = settings.projectSettingsOverrides[projectId];
    const instances = { ...current?.providerInstances };
    const instance = { ...instances[instanceId] };
    if (value === undefined) delete instance.enabled;
    else instance.enabled = value;
    if (Object.keys(instance).length > 0) instances[instanceId] = instance;
    else delete instances[instanceId];

    const { providerInstances: _omit, ...rest } = current ?? {};
    const nextEntry: ProjectSettingsOverrides = { ...rest, providerInstances: instances };
    patch[projectId] =
      Object.keys(rest).length === 0 && Object.keys(instances).length === 0 ? null : nextEntry;
  }
  return patch;
}

export function classifyProviderEnvironmentAccess(input: {
  readonly connectionPhase: EnvironmentConnectionPhase;
  readonly hasServerConfig: boolean;
  readonly operateAccess: ProviderOperateAccess;
}): ProviderEnvironmentAccess {
  if (input.connectionPhase === "error") {
    return { kind: "error" };
  }
  if (input.connectionPhase !== "connected") {
    return { kind: "unavailable" };
  }
  if (!input.hasServerConfig) {
    return { kind: "loading", reason: "config" };
  }
  if (input.operateAccess === "pending") {
    return { kind: "loading", reason: "permissions" };
  }
  if (input.operateAccess === "denied") {
    return { kind: "read-only" };
  }
  return { kind: "editable" };
}

const GROK_DRIVER_KIND = ProviderDriverKind.make("grok");
const CURSOR_DRIVER_KIND = ProviderDriverKind.make("cursor");

function withConfigEnabled(config: unknown, enabled: boolean): Record<string, unknown> | undefined {
  if (typeof config !== "object" || config === null || Array.isArray(config)) {
    return undefined;
  }
  if (!("enabled" in config)) return undefined;
  return { ...(config as Record<string, unknown>), enabled };
}

export interface CursorToGrokBuildSwitchPlan {
  readonly targetInstanceId: ProviderInstanceId;
  readonly targetInstance: ProviderInstanceConfig;
  readonly nextCursorInstance: ProviderInstanceConfig;
  readonly reusedEnabledGrok: boolean;
}

/**
 * Plans a one-click migration from a legacy Cursor instance to Grok Build:
 * enables (or creates) a Grok Build instance and disables the Cursor instance
 * while preserving past configuration and threads.
 */
export function planCursorToGrokBuildSwitch(input: {
  readonly cursorInstanceId: ProviderInstanceId;
  readonly cursorInstance: ProviderInstanceConfig;
  readonly providerInstances: Readonly<Record<string, ProviderInstanceConfig>>;
}): CursorToGrokBuildSwitchPlan {
  const defaultGrokId = defaultInstanceIdForDriver(GROK_DRIVER_KIND);
  const defaultCursorId = defaultInstanceIdForDriver(CURSOR_DRIVER_KIND);
  const existingDefaultGrok = input.providerInstances[defaultGrokId];
  const defaultGrokAlreadyEnabled =
    existingDefaultGrok !== undefined && resolveProviderInstanceEnabled(existingDefaultGrok);

  const cursorConfigDisabled = withConfigEnabled(input.cursorInstance.config, false);
  const nextCursorInstance: ProviderInstanceConfig = {
    ...input.cursorInstance,
    enabled: false,
    ...(cursorConfigDisabled !== undefined ? { config: cursorConfigDisabled } : {}),
  };

  if (input.cursorInstanceId === defaultCursorId || !defaultGrokAlreadyEnabled) {
    const existingConfigEnabled = existingDefaultGrok
      ? withConfigEnabled(existingDefaultGrok.config, true)
      : undefined;
    const targetInstance: ProviderInstanceConfig = existingDefaultGrok
      ? {
          ...existingDefaultGrok,
          driver: GROK_DRIVER_KIND,
          enabled: true,
          ...(existingConfigEnabled !== undefined ? { config: existingConfigEnabled } : {}),
        }
      : {
          driver: GROK_DRIVER_KIND,
          enabled: true,
          ...(input.cursorInstance.accentColor
            ? { accentColor: input.cursorInstance.accentColor }
            : {}),
        };
    return {
      targetInstanceId: defaultGrokId,
      targetInstance,
      nextCursorInstance,
      reusedEnabledGrok: defaultGrokAlreadyEnabled,
    };
  }

  const existingIds = new Set(Object.keys(input.providerInstances));
  const rawLabel = input.cursorInstance.displayName?.trim() ?? "";
  const migratedLabel =
    rawLabel.length > 0 && rawLabel.toLowerCase() !== "cursor" ? rawLabel : "Grok Build";
  const targetInstanceId = ProviderInstanceId.make(
    deriveAvailableInstanceId(
      (candidate) => deriveInstanceId(GROK_DRIVER_KIND, candidate),
      migratedLabel,
      existingIds,
    ),
  );
  const targetInstance: ProviderInstanceConfig = {
    driver: GROK_DRIVER_KIND,
    enabled: true,
    ...(migratedLabel !== "Grok Build" ? { displayName: migratedLabel } : {}),
    ...(input.cursorInstance.accentColor ? { accentColor: input.cursorInstance.accentColor } : {}),
  };
  return {
    targetInstanceId,
    targetInstance,
    nextCursorInstance,
    reusedEnabledGrok: false,
  };
}
