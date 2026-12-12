import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId, OceanMcpServer } from "@ocean/contracts";
import { useGT } from "gt-react";
import { PencilIcon, PlusIcon, Trash2Icon } from "lucide-react";
import { Button } from "../ui/button";
import { Badge } from "../ui/badge";
import { Switch } from "../ui/switch";
import { serverEnvironment } from "../../state/server";
import { SettingsPageContainer, SettingsSection } from "./settingsLayout";
import { useAtomCommand } from "../../state/use-atom-command";

export function McpServersSettingsPanel({ environmentId }: { environmentId: EnvironmentId }) {
  const gt = useGT();
  const result = useAtomValue(serverEnvironment.oceanMcpServers({ environmentId, input: {} }));
  const options = { reportFailure: false, reportDefect: false };
  const upsert = useAtomCommand(serverEnvironment.upsertOceanMcpServer, options);
  const remove = useAtomCommand(serverEnvironment.removeOceanMcpServer, options);
  const canWrite = useAtomValue(
    serverEnvironment.upsertOceanMcpServer.permissionAtom(environmentId),
  );
  const servers = result._tag === "Success" ? result.value.servers : [];
  const toggle = (server: OceanMcpServer, enabled: boolean) =>
    upsert({
      environmentId,
      input: server.builtIn
        ? { name: server.name, enabled }
        : {
            name: server.name,
            ...(server.url
              ? { url: server.url }
              : server.command
                ? { command: server.command }
                : {}),
            ...(server.transport === "stdio" ? { args: server.args } : {}),
            enabled,
          },
    });

  return (
    <SettingsPageContainer>
      <SettingsSection title={gt("MCP servers")}>
        {servers.length ? (
          servers.map((server) => (
            <div key={server.name} className="flex items-center gap-3 border-b py-3">
              <span
                aria-hidden="true"
                className={`size-2 shrink-0 rounded-full ${server.status === "online" ? "bg-success" : "bg-muted-foreground"}`}
              />
              <div className="min-w-0 flex-1">
                <div className="font-medium">{server.name}</div>
                <div className="truncate font-mono text-xs text-muted-foreground">
                  {server.url ?? [server.command, ...server.args].filter(Boolean).join(" ")}
                </div>
                {server.envKeys.map((key) => (
                  <Badge key={key} className="mr-1">
                    {key}
                  </Badge>
                ))}
              </div>
              <span className="shrink-0 text-xs text-muted-foreground">
                {server.status === "online"
                  ? gt("Online")
                  : server.status === "offline"
                    ? gt("Offline (app not running)")
                    : server.status === "remote"
                      ? gt("Remote")
                      : gt("Local command")}
              </span>
              <Switch
                checked={server.enabled}
                disabled={!canWrite}
                aria-label={gt("Enable {name}", { name: server.name })}
                onCheckedChange={(enabled) => void toggle(server, enabled)}
              />
              {canWrite && (
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label={gt("Edit {name}", { name: server.name })}
                >
                  <PencilIcon />
                </Button>
              )}
              {canWrite && !server.builtIn && (
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label={gt("Remove {name}", { name: server.name })}
                  onClick={() => void remove({ environmentId, input: { name: server.name } })}
                >
                  <Trash2Icon />
                </Button>
              )}
            </div>
          ))
        ) : (
          <div className="flex items-center justify-between gap-4">
            <p className="text-sm text-muted-foreground">
              {gt("MCP servers connect coding agents to tools and context from other services.")}
            </p>
            <Button disabled={!canWrite}>
              <PlusIcon />
              {gt("Add server")}
            </Button>
          </div>
        )}
      </SettingsSection>
    </SettingsPageContainer>
  );
}
