import type { ProjectId, ServerSettings } from "@ocean/contracts";
import { resolveProjectSettings } from "@ocean/shared/projectSettings";

/** Groups of the Ocean MCP server's tools, as the server grants them to an agent's session. */
export type OceanMcpToolGroup =
  | "orchestration"
  | "worktree"
  | "pull-requests"
  | "issues"
  | "preview"
  | "device";

export interface AgentMcpServer {
  readonly id: "ocean";
  /** Tool groups the session was given, in the order the server lists them. */
  readonly toolGroups: ReadonlyArray<OceanMcpToolGroup>;
}

type AccessSettings = Pick<
  ServerSettings,
  | "projectSettingsOverrides"
  | "enableAgentBrowserAccess"
  | "enableAgentDeviceAccess"
  | "enableDeviceSupport"
>;

/**
 * The MCP servers an Ocean-launched agent is given. The server issues every session the Ocean
 * server with orchestration, worktree, pull-request, and issue tools; browser and device tools
 * follow the project's agent-access settings. This mirrors that decision from settings the client
 * already holds, so it adds nothing to the wire.
 */
export function deriveAgentMcpServers(input: {
  readonly settings: AccessSettings | null | undefined;
  readonly projectId: ProjectId | null;
}): ReadonlyArray<AgentMcpServer> {
  const toolGroups: OceanMcpToolGroup[] = ["orchestration", "worktree", "pull-requests", "issues"];
  if (input.settings !== null && input.settings !== undefined) {
    const effective = resolveProjectSettings(
      input.settings as ServerSettings,
      input.projectId,
    ).settings;
    if (effective.enableAgentBrowserAccess) toolGroups.push("preview");
    if (input.settings.enableDeviceSupport && effective.enableAgentDeviceAccess) {
      toolGroups.push("device");
    }
  }
  return [{ id: "ocean", toolGroups }];
}
