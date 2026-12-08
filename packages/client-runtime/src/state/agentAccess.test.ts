import { DEFAULT_SERVER_SETTINGS, ProjectId } from "@ocean/contracts";
import { describe, expect, it } from "vite-plus/test";

import { deriveAgentMcpServers } from "./agentAccess.ts";

const projectId = ProjectId.make("project");
const settings = (overrides: Record<string, unknown> = {}) =>
  ({
    ...DEFAULT_SERVER_SETTINGS,
    projectSettingsOverrides: {},
    enableAgentBrowserAccess: true,
    enableAgentDeviceAccess: true,
    enableDeviceSupport: false,
    ...overrides,
  }) as Parameters<typeof deriveAgentMcpServers>[0]["settings"];

describe("deriveAgentMcpServers", () => {
  it("always gives the Ocean server its core tools", () => {
    expect(deriveAgentMcpServers({ settings: null, projectId })).toEqual([
      { id: "ocean", toolGroups: ["orchestration", "worktree", "pull-requests", "issues"] },
    ]);
  });

  it("adds browser tools unless the project withholds them", () => {
    expect(deriveAgentMcpServers({ settings: settings(), projectId })[0]?.toolGroups).toContain(
      "preview",
    );
    expect(
      deriveAgentMcpServers({
        settings: settings({
          projectSettingsOverrides: { [projectId]: { enableAgentBrowserAccess: false } },
        }),
        projectId,
      })[0]?.toolGroups,
    ).not.toContain("preview");
  });

  it("adds device tools only when device support is on and the agent may use it", () => {
    const groups = (value: Record<string, unknown>) =>
      deriveAgentMcpServers({ settings: settings(value), projectId })[0]?.toolGroups;
    expect(groups({})).not.toContain("device");
    expect(groups({ enableDeviceSupport: true })).toContain("device");
    expect(groups({ enableDeviceSupport: true, enableAgentDeviceAccess: false })).not.toContain(
      "device",
    );
  });
});
