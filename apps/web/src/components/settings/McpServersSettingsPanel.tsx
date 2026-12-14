import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import type { EnvironmentId, OceanMcpServer } from "@ocean/contracts";
import { useGT } from "gt-react";
import { PencilIcon, PlusIcon, Trash2Icon } from "lucide-react";
import { useState } from "react";
import { ensureLocalApi } from "../../localApi";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Switch } from "../ui/switch";
import { toastManager } from "../ui/toast";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { SettingsPageContainer, SettingsRow, SettingsSection } from "./settingsLayout";
import { parseMcpEnvironment } from "./mcpEnvironment.logic";
import { Textarea } from "../ui/textarea";

export function McpServersSettingsPanel({ environmentId }: { environmentId: EnvironmentId }) {
  const gt = useGT();
  const serversAtom = serverEnvironment.oceanMcpServers({ environmentId, input: {} });
  const result = useAtomValue(serversAtom);
  const refresh = useAtomRefresh(serversAtom);
  const options = { reportFailure: false, reportDefect: false };
  const upsert = useAtomCommand(serverEnvironment.upsertOceanMcpServer, options);
  const remove = useAtomCommand(serverEnvironment.removeOceanMcpServer, options);
  const canWrite = useAtomValue(
    serverEnvironment.upsertOceanMcpServer.permissionAtom(environmentId),
  );
  const [edit, setEdit] = useState<OceanMcpServer | null>(null);
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [type, setType] = useState<"http" | "stdio">("http");
  const [url, setUrl] = useState("");
  const [command, setCommand] = useState("");
  const [args, setArgs] = useState("");
  const [env, setEnv] = useState("");
  const [enabled, setEnabled] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const servers = result._tag === "Success" ? result.value.servers : [];
  const begin = (server?: OceanMcpServer) => {
    setEdit(server ?? null);
    setName(server?.name ?? "");
    setType(server?.transport ?? "http");
    setUrl(server?.url ?? "");
    setCommand(server?.command ?? "");
    setArgs(server?.args.join("\n") ?? "");
    setEnv("");
    setEnabled(server?.enabled ?? true);
    setError(null);
    setOpen(true);
  };
  const run = async (fn: () => Promise<{ _tag: string; cause?: unknown }>) => {
    setPending(true);
    setError(null);
    try {
      const r = await fn();
      if (r._tag === "Failure") {
        const message =
          r.cause instanceof Error ? r.cause.message : gt("Could not update MCP server.");
        if (open) setError(message);
        else toastManager.add({ type: "error", title: message });
      } else {
        setOpen(false);
        refresh();
      }
    } catch (e) {
      const message = e instanceof Error ? e.message : gt("Could not update MCP server.");
      if (open) setError(message);
      else toastManager.add({ type: "error", title: message });
    } finally {
      setPending(false);
    }
  };
  const toggle = (s: OceanMcpServer, value: boolean) =>
    run(() =>
      upsert({
        environmentId,
        input: s.builtIn
          ? { mode: "update", name: s.name, enabled: value }
          : {
              mode: "update",
              name: s.name,
              ...(s.url ? { url: s.url } : { command: s.command! }),
              ...(s.transport === "stdio" ? { args: s.args } : {}),
              enabled: value,
            },
      }),
    );
  // An empty textarea keeps the saved variables, so clearing them is its own explicit action.
  const save = (clearEnv = false) => {
    const parsedEnv = parseMcpEnvironment(env);
    if (!clearEnv && env.trim() && parsedEnv === null) {
      setError(gt("Each environment line must look like KEY=VALUE."));
      return;
    }
    return run(() =>
      upsert({
        environmentId,
        input: {
          mode: edit ? "update" : "create",
          name,
          ...(type === "http" ? { url } : { command, args: args.split("\n").filter(Boolean) }),
          ...(clearEnv ? { env: {} } : env.trim() ? { env: parsedEnv! } : {}),
          enabled,
        },
      }),
    );
  };
  const queryError = result._tag === "Failure" ? result.cause : null;
  const statusLabel = (status: OceanMcpServer["status"]) => {
    switch (status) {
      case "online":
        return gt("Online");
      case "offline":
        return gt("Offline (app not running)");
      case "remote":
        return gt("Remote");
      case "local":
        return gt("Local command");
    }
  };
  return (
    <SettingsPageContainer>
      <SettingsSection
        title={gt("MCP servers")}
        headerAction={
          <Button disabled={!canWrite} onClick={() => begin()}>
            <PlusIcon />
            {gt("Add server")}
          </Button>
        }
      >
        {result._tag === "Initial" ? null : queryError ? (
          <div className="p-3 text-sm">
            {queryError instanceof Error ? queryError.message : gt("Could not load MCP servers.")}{" "}
            <Button variant="outline" onClick={() => refresh()}>
              {gt("Retry")}
            </Button>
          </div>
        ) : servers.length ? (
          servers.map((s) => (
            <SettingsRow
              key={s.name}
              title={s.name}
              description={
                <>
                  <span className="truncate font-mono text-xs">
                    {s.url ?? [s.command, ...s.args].filter(Boolean).join(" ")}
                  </span>{" "}
                  {s.envKeys.map((key) => (
                    <Badge key={key}>{key}</Badge>
                  ))}
                </>
              }
              status={
                <span className="flex items-center gap-2">
                  <i
                    className={`size-2 rounded-full ${s.status === "online" ? "bg-success" : s.status === "offline" ? "bg-warning" : "bg-muted-foreground"}`}
                  />
                  {statusLabel(s.status)}
                </span>
              }
              control={
                <div className="flex gap-1">
                  <Switch
                    checked={s.enabled}
                    disabled={!canWrite}
                    aria-label={gt("Enable {name}", { name: s.name })}
                    onCheckedChange={(v) => void toggle(s, v)}
                  />
                  {canWrite && (
                    <Button
                      variant="ghost"
                      size="icon"
                      onClick={() => begin(s)}
                      aria-label={gt("Edit {name}", { name: s.name })}
                    >
                      <PencilIcon />
                    </Button>
                  )}
                  {canWrite && !s.builtIn && (
                    <Button
                      variant="ghost"
                      size="icon"
                      aria-label={gt("Remove {name}", { name: s.name })}
                      onClick={async () => {
                        if (
                          await ensureLocalApi().dialogs.confirm(
                            gt("Remove MCP server {name}? Coding agents will lose its tools.", {
                              name: s.name,
                            }),
                            { variant: "destructive" },
                          )
                        )
                          void run(() => remove({ environmentId, input: { name: s.name } }));
                      }}
                    >
                      <Trash2Icon />
                    </Button>
                  )}
                </div>
              }
            />
          ))
        ) : (
          <p className="p-3 text-sm text-muted-foreground">
            {gt("MCP servers connect coding agents to tools and context from other services.")}
          </p>
        )}
      </SettingsSection>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogPopup>
          <DialogHeader>
            <DialogTitle>{edit ? gt("Edit MCP server") : gt("Add MCP server")}</DialogTitle>
            <DialogDescription>
              {gt("Connect coding agents to tools and context from other services.")}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3 p-4">
            {edit?.builtIn ? (
              <label className="flex gap-2">
                {gt("Enabled")}
                <Switch checked={enabled} onCheckedChange={setEnabled} />
              </label>
            ) : (
              <>
                <label className="block text-sm">
                  {gt("Name")}
                  <Input value={name} disabled={!!edit} onChange={(e) => setName(e.target.value)} />
                </label>
                <ToggleGroup
                  value={[type]}
                  onValueChange={(v) => {
                    if (v[0] === "http" || v[0] === "stdio") setType(v[0]);
                  }}
                >
                  <Toggle value="http">{gt("URL")}</Toggle>
                  <Toggle value="stdio">{gt("Command")}</Toggle>
                </ToggleGroup>
                {type === "http" ? (
                  <label className="block text-sm">
                    {gt("URL")}
                    <Input value={url} onChange={(e) => setUrl(e.target.value)} />
                  </label>
                ) : (
                  <>
                    <label className="block text-sm">
                      {gt("Command")}
                      <Input value={command} onChange={(e) => setCommand(e.target.value)} />
                    </label>
                    <label className="block text-sm">
                      {gt("Arguments (one per line)")}
                      <Textarea value={args} onChange={(e) => setArgs(e.target.value)} />
                    </label>
                  </>
                )}
                <label className="block text-sm">
                  {gt("Environment variables (KEY=VALUE, one per line)")}
                  <Textarea
                    value={env}
                    onChange={(e) => setEnv(e.target.value)}
                    placeholder={
                      edit
                        ? gt(
                            "Leave empty to keep the saved variables ({keys}). Enter new lines to replace them.",
                            { keys: edit.envKeys.join(", ") },
                          )
                        : gt("KEY=VALUE")
                    }
                  />
                </label>
                {edit && edit.envKeys.length > 0 && (
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={pending}
                    onClick={() => void save(true)}
                  >
                    {gt("Clear saved variables")}
                  </Button>
                )}
                <label className="flex gap-2">
                  {gt("Enabled")}
                  <Switch checked={enabled} onCheckedChange={setEnabled} />
                </label>
              </>
            )}
            {error && (
              <p role="alert" className="text-sm text-destructive">
                {error}
              </p>
            )}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)}>
              {gt("Cancel")}
            </Button>
            <Button
              disabled={pending || (!edit?.builtIn && !name.trim())}
              onClick={() => void save()}
            >
              {gt("Save")}
            </Button>
          </DialogFooter>
        </DialogPopup>
      </Dialog>
    </SettingsPageContainer>
  );
}
