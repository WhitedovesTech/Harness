import type { EnvironmentId, ServerProvider } from "@ocean/contracts";
import { useGT, useMessages } from "gt-react";

import {
  McpServerList,
  ProviderMcpServerList,
  useAgentMcpServers,
  useProviderMcpServers,
} from "../chat/AgentAccess";
import { resolveCompatibleRuntimeMode, runtimeModeConfig } from "../chat/runtimeModeConfig";
import { SettingsRow, SettingsSection } from "./settingsLayout";

/**
 * What an agent on this provider can do: the permission modes it runs in and the MCP servers
 * Ocean gives it, so a user can see the access before starting a thread or a sub-agent.
 */
export function ProviderAgentAccessSection(props: {
  readonly environmentId: EnvironmentId;
  readonly provider: ServerProvider;
}) {
  const gt = useGT();
  const m = useMessages();
  const servers = useAgentMcpServers(props.environmentId, null);
  const ownServers = useProviderMcpServers(props.environmentId, props.provider.driver);
  const { modes } = resolveCompatibleRuntimeMode(
    "full-access",
    props.provider.supportedRuntimeModes,
  );
  return (
    <SettingsSection title={gt("Agent access")}>
      <SettingsRow
        title={gt("Permission modes")}
        description={gt("How much an agent on this provider may do without asking.")}
      >
        <ul className="m-0 flex list-none flex-wrap gap-1.5 p-0 pt-2">
          {modes.map((mode) => {
            const { icon: Icon, label } = runtimeModeConfig[mode];
            return (
              <li
                key={mode}
                className="inline-flex items-center gap-1.5 rounded-md bg-foreground/5 px-2 py-1 text-xs text-foreground/90"
              >
                <Icon aria-hidden className="size-3.5 text-muted-foreground" />
                {m(label)}
              </li>
            );
          })}
        </ul>
      </SettingsRow>
      <SettingsRow
        title={gt("MCP servers")}
        description={gt("Tools Ocean gives every agent here, including its sub-agents.")}
      >
        <McpServerList servers={servers} className="pt-2 text-xs" />
      </SettingsRow>
      <SettingsRow
        title={gt("Configured MCP servers")}
        description={gt("Servers in this provider's own configuration, which it loads on its own.")}
      >
        <ProviderMcpServerList servers={ownServers} className="pt-2 text-xs" />
      </SettingsRow>
    </SettingsSection>
  );
}
