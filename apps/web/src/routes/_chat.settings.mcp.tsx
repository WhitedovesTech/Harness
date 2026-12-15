import { createFileRoute } from "@tanstack/react-router";
import { McpServersSettingsPanel } from "../components/settings/McpServersSettingsPanel";
import { useSettingsScope } from "../components/settings/SettingsScopeContext";

function McpRoute() {
  const { environment } = useSettingsScope();
  return environment ? <McpServersSettingsPanel environmentId={environment.environmentId} /> : null;
}

export const Route = createFileRoute("/_chat/settings/mcp")({ component: McpRoute });
