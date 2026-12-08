import {
  deriveAgentMcpServers,
  type AgentMcpServer,
  type OceanMcpToolGroup,
} from "@ocean/client-runtime/state/agent-access";
import type {
  EnvironmentId,
  ProjectId,
  ProviderInteractionMode,
  RuntimeMode,
} from "@ocean/contracts";
import { msg, T, useMessages } from "gt-react";
import { ServerIcon } from "lucide-react";

import { useEnvironmentSettings } from "../../hooks/useSettings";
import { cn } from "../../lib/utils";
import { runtimeModeConfig } from "./runtimeModeConfig";

const TOOL_GROUP_LABELS: Record<OceanMcpToolGroup, string> = {
  orchestration: msg("Agents and threads"),
  worktree: msg("Worktrees"),
  "pull-requests": msg("Pull requests"),
  issues: msg("Issues"),
  preview: msg("Browser preview"),
  device: msg("Devices"),
};

/** The MCP servers an agent has, derived from the environment's agent-access settings. */
export function useAgentMcpServers(
  environmentId: EnvironmentId,
  projectId: ProjectId | null,
): ReadonlyArray<AgentMcpServer> {
  const settings = useEnvironmentSettings(environmentId);
  return deriveAgentMcpServers({ settings, projectId });
}

export function RuntimeModeSummary(props: {
  readonly runtimeMode: RuntimeMode;
  readonly interactionMode?: ProviderInteractionMode | undefined;
  readonly inherited?: boolean | undefined;
  readonly className?: string;
}) {
  const m = useMessages();
  const config = runtimeModeConfig[props.runtimeMode];
  const Icon = config.icon;
  return (
    <div className={cn("flex min-w-0 flex-col gap-0.5", props.className)}>
      <span className="flex min-w-0 items-center gap-1.5 text-foreground/90">
        <Icon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
        <span className="truncate">{m(config.label)}</span>
      </span>
      <span className="text-muted-foreground">{m(config.description)}</span>
      {props.interactionMode === "plan" ? (
        <span className="text-muted-foreground">
          <T>Plan mode: it proposes changes instead of making them.</T>
        </span>
      ) : null}
      {props.inherited ? (
        <span className="text-muted-foreground">
          <T>Same as the agent that started it.</T>
        </span>
      ) : null}
    </div>
  );
}

export function McpServerList(props: {
  readonly servers: ReadonlyArray<AgentMcpServer>;
  /** A delegated agent's tools are scoped to its task. */
  readonly subagent?: boolean;
  readonly className?: string;
}) {
  const m = useMessages();
  return (
    <ul className={cn("m-0 flex list-none flex-col gap-1.5 p-0", props.className)}>
      {props.servers.map((server) => (
        <li key={server.id} className="flex min-w-0 flex-col gap-1">
          <span className="flex items-center gap-1.5 text-foreground/90">
            <ServerIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
            <span>Ocean</span>
          </span>
          <ul className="m-0 flex list-none flex-wrap gap-1 p-0">
            {server.toolGroups.map((group) => (
              <li
                key={group}
                className="rounded-md bg-foreground/5 px-1.5 py-0.5 text-2xs text-muted-foreground"
              >
                {m(TOOL_GROUP_LABELS[group])}
              </li>
            ))}
          </ul>
          {props.subagent ? (
            <span className="text-muted-foreground">
              <T>Scoped to its task. It cannot message the agent that started it.</T>
            </span>
          ) : null}
        </li>
      ))}
    </ul>
  );
}
