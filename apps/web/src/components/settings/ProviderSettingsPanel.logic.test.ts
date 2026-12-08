import {
  AuthProvidersManageScope,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerSettings,
} from "@ocean/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  buildProviderInstanceOverridePatch,
  planCursorToGrokBuildSwitch,
  resolveRemoteOperateAccess,
} from "./ProviderSettingsPanel.logic";

describe("buildProviderInstanceOverridePatch", () => {
  const projectId = ProjectId.make("project-a");
  const instanceId = ProviderInstanceId.make("codex_work");

  it("writes the same choice to every checkout of the project", () => {
    const siblingId = ProjectId.make("project-a-worktree");
    const settings: Pick<ServerSettings, "projectSettingsOverrides"> = {
      projectSettingsOverrides: {
        [siblingId]: { newWorktreesStartFromOrigin: true },
      },
    };

    expect(
      buildProviderInstanceOverridePatch(settings, [projectId, siblingId], instanceId, false),
    ).toEqual({
      [projectId]: { providerInstances: { [instanceId]: { enabled: false } } },
      [siblingId]: {
        newWorktreesStartFromOrigin: true,
        providerInstances: { [instanceId]: { enabled: false } },
      },
    });
  });

  it("resets the only override by clearing the whole project entry", () => {
    const settings: Pick<ServerSettings, "projectSettingsOverrides"> = {
      projectSettingsOverrides: {
        [projectId]: { providerInstances: { [instanceId]: { enabled: true } } },
      },
    };

    expect(
      buildProviderInstanceOverridePatch(settings, [projectId], instanceId, undefined),
    ).toEqual({ [projectId]: null });
  });

  it("sends providerInstances: {} explicitly when clearing the last instance override leaves other keys", () => {
    const settings: Pick<ServerSettings, "projectSettingsOverrides"> = {
      projectSettingsOverrides: {
        [projectId]: {
          newWorktreesStartFromOrigin: true,
          providerInstances: { [instanceId]: { enabled: true } },
        },
      },
    };

    expect(
      buildProviderInstanceOverridePatch(settings, [projectId], instanceId, undefined),
    ).toEqual({
      [projectId]: { newWorktreesStartFromOrigin: true, providerInstances: {} },
    });
  });
});

describe("remote operate access", () => {
  it("does not treat the old orchestration grant as provider management", () => {
    expect(
      resolveRemoteOperateAccess({
        session: {
          authenticated: true,
          scopes: ["orchestration:operate"],
          auth: { serverUpdateScope: "environment:maintain" },
        },
        isPending: false,
        hasError: false,
      }),
    ).toBe("denied");
  });

  it("accepts the orchestration grant from a server that predates providers:manage", () => {
    expect(
      resolveRemoteOperateAccess({
        session: { authenticated: true, scopes: ["orchestration:operate"], auth: {} },
        isPending: false,
        hasError: false,
      }),
    ).toBe("granted");
  });
  it("derives access from the environment session's granted scopes", () => {
    expect(
      resolveRemoteOperateAccess({
        session: { authenticated: true, scopes: [AuthProvidersManageScope] },
        isPending: false,
        hasError: false,
      }),
    ).toBe("granted");
    expect(
      resolveRemoteOperateAccess({
        session: { authenticated: true, scopes: ["orchestration:read"] },
        isPending: false,
        hasError: false,
      }),
    ).toBe("denied");
    expect(
      resolveRemoteOperateAccess({
        session: { authenticated: false },
        isPending: false,
        hasError: false,
      }),
    ).toBe("denied");
  });
});

describe("planCursorToGrokBuildSwitch", () => {
  const cursorDriver = ProviderDriverKind.make("cursor");
  const grokDriver = ProviderDriverKind.make("grok");

  it("enables the default grok instance and disables cursor", () => {
    const plan = planCursorToGrokBuildSwitch({
      cursorInstanceId: ProviderInstanceId.make("cursor"),
      cursorInstance: {
        driver: cursorDriver,
        enabled: true,
        accentColor: "#2563eb",
        config: { enabled: true },
      },
      providerInstances: {
        cursor: { driver: cursorDriver, enabled: true, config: { enabled: true } },
      },
    });

    expect(plan.targetInstanceId).toBe("grok");
    expect(plan.reusedEnabledGrok).toBe(false);
    expect(plan.targetInstance).toEqual({
      driver: "grok",
      enabled: true,
      accentColor: "#2563eb",
    });
    expect(plan.nextCursorInstance).toEqual({
      driver: "cursor",
      enabled: false,
      accentColor: "#2563eb",
      config: { enabled: false },
    });
  });

  it("reuses an already enabled default grok instance when switching the default cursor slot", () => {
    const plan = planCursorToGrokBuildSwitch({
      cursorInstanceId: ProviderInstanceId.make("cursor"),
      cursorInstance: { driver: cursorDriver, enabled: true },
      providerInstances: {
        cursor: { driver: cursorDriver, enabled: true },
        grok: { driver: grokDriver, enabled: true, config: { binaryPath: "/custom/grok" } },
      },
    });

    expect(plan.targetInstanceId).toBe("grok");
    expect(plan.reusedEnabledGrok).toBe(true);
    expect(plan.targetInstance).toMatchObject({
      driver: "grok",
      enabled: true,
      config: { binaryPath: "/custom/grok" },
    });
    expect(plan.nextCursorInstance.enabled).toBe(false);
  });

  it("creates a distinct grok instance for a secondary cursor account when default grok is already enabled", () => {
    const plan = planCursorToGrokBuildSwitch({
      cursorInstanceId: ProviderInstanceId.make("cursor_work"),
      cursorInstance: { driver: cursorDriver, displayName: "Work", enabled: true },
      providerInstances: {
        grok: { driver: grokDriver, enabled: true },
        cursor_work: { driver: cursorDriver, displayName: "Work", enabled: true },
      },
    });

    expect(plan.targetInstanceId).toBe("grok_work");
    expect(plan.reusedEnabledGrok).toBe(false);
    expect(plan.targetInstance).toEqual({
      driver: "grok",
      enabled: true,
      displayName: "Work",
    });
    expect(plan.nextCursorInstance.enabled).toBe(false);
  });
});
