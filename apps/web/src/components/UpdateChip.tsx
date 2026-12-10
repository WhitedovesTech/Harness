import { useNavigate } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { CircleArrowUpIcon } from "lucide-react";
import { APP_VERSION } from "~/branding";
import { ensureLocalApi } from "~/localApi";
import { useDesktopUpdateState } from "~/state/desktopUpdate";
import { useEnvironments } from "~/state/environments";
import { resolveServerConfigVersionMismatch } from "~/versionSkew";
import {
  getDesktopUpdateInstallConfirmationMessage,
  resolveDesktopUpdateButtonAction,
} from "./desktopUpdate.logic";
import { installLocalUpdate } from "./sidebar/SidebarUpdatePill";
import { Button } from "./ui/button";

function useAvailableUpdate() {
  const desktop = useDesktopUpdateState();
  const { environments } = useEnvironments();
  const action = desktop ? resolveDesktopUpdateButtonAction(desktop) : "none";
  const version = desktop?.downloadedVersion ?? desktop?.availableVersion;
  if (
    desktop &&
    version &&
    (action === "download" || action === "install" || desktop.status === "downloading")
  ) {
    return { kind: "desktop" as const, version, ready: action === "install", state: desktop };
  }
  const server = environments.find(
    (environment) =>
      environment.connection.phase === "connected" &&
      resolveServerConfigVersionMismatch(environment.serverConfig),
  );
  return server
    ? { kind: "server" as const, version: APP_VERSION, ready: false, label: server.label }
    : null;
}

export function UpdateChip() {
  const update = useAvailableUpdate();
  const navigate = useNavigate();
  const gt = useGT();
  if (!update) return null;
  const title =
    update.kind === "desktop"
      ? gt("Ocean app")
      : gt("Server on {environment}", { environment: update.label });
  return (
    <Button
      size="xs"
      variant="secondary"
      title={title}
      onClick={() => {
        if (update.kind === "desktop" && update.ready && window.desktopBridge) {
          const bridge = window.desktopBridge;
          void ensureLocalApi()
            .dialogs.confirm(getDesktopUpdateInstallConfirmationMessage(update.state), {
              initialFocus: "confirm",
            })
            .then((confirmed) => {
              if (confirmed) void installLocalUpdate(bridge);
            });
        } else {
          void navigate({ to: "/settings/about", hash: "app-version" });
        }
      }}
    >
      <CircleArrowUpIcon aria-hidden />
      {update.ready ? gt("Restart to update") : gt("Update {version}", { version: update.version })}
    </Button>
  );
}
