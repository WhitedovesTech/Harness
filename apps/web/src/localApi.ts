import type {
  ConfirmDialogOptions,
  ContextMenuItem,
  ContextMenuSource,
  LocalApi,
} from "@ocean/contracts";
import { msg } from "gt-react";

import { isWebUrl } from "./browser/webUrl";
import { requestConfirmDialog } from "./confirmDialog";
import { dismissContextMenu, showContextMenuFallback } from "./contextMenuFallback";
import { readBrowserClientSettings, writeBrowserClientSettings } from "./clientPersistenceStorage";
import { m } from "./i18n/messages";

let cachedApi: LocalApi | undefined;

type TauriWindow = Window & {
  readonly __OCEAN_TAURI__?: boolean;
  readonly __TAURI_INTERNALS__?: {
    readonly invoke?: (cmd: string, args?: Record<string, unknown>) => Promise<unknown>;
  };
};

async function openExternalViaLocalServer(url: string): Promise<boolean> {
  try {
    const response = await fetch("/api/shell/open-external", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url }),
      credentials: "include",
    });
    return response.ok;
  } catch {
    return false;
  }
}

export function createLocalApi(): LocalApi {
  return {
    dialogs: {
      pickFolder: async (options) => {
        if (!window.desktopBridge) return null;
        return window.desktopBridge.pickFolder(options);
      },
      confirm: async (message, options?: ConfirmDialogOptions) => {
        return requestConfirmDialog(message, options) ?? false;
      },
    },
    shell: {
      openExternal: async (url) => {
        if (window.desktopBridge) {
          const opened = await window.desktopBridge.openExternal(url);
          if (!opened) {
            throw new Error(m(msg("Unable to open link.")));
          }
          return;
        }

        if (!isWebUrl(url)) throw new Error(m(msg("Unable to open link.")));
        const tauriWindow = window as TauriWindow;
        if (tauriWindow.__OCEAN_TAURI__) {
          const invoke = tauriWindow.__TAURI_INTERNALS__?.invoke;
          if (invoke) {
            try {
              await invoke("open_external_url", { url });
              return;
            } catch {
              // Fall through to local server / navigation fallback below.
            }
          }
          if (await openExternalViaLocalServer(url)) {
            return;
          }
          window.location.assign(url);
          return;
        }
        const popup = window.open(url, "_blank", "noopener,noreferrer");
        if (
          !popup &&
          (window.location.hostname === "127.0.0.1" || window.location.hostname === "localhost")
        ) {
          await openExternalViaLocalServer(url);
        }
      },
      openSystemSettings: async (pane) => {
        if (!window.desktopBridge) {
          throw new Error(m(msg("Unable to open System Settings.")));
        }
        const opened = await window.desktopBridge.openSystemSettings(pane);
        if (!opened) {
          throw new Error(m(msg("Unable to open System Settings.")));
        }
      },
    },
    contextMenu: {
      show: async <T extends string>(
        items: readonly ContextMenuItem<T>[],
        position?: { x: number; y: number },
        source?: ContextMenuSource,
      ): Promise<T | null> => {
        if (window.desktopBridge) {
          return window.desktopBridge.showContextMenu(items, position, source) as Promise<T | null>;
        }
        return showContextMenuFallback(items, position, source);
      },
      // Unlike native menus, the DOM fallback needs dismissal when underlying state disappears.
      close: async () => {
        if (!window.desktopBridge) {
          dismissContextMenu();
        }
      },
    },
    persistence: {
      getClientSettings: async () => {
        if (window.desktopBridge) {
          return window.desktopBridge.getClientSettings();
        }
        return readBrowserClientSettings();
      },
      setClientSettings: async (settings) => {
        if (window.desktopBridge) {
          return window.desktopBridge.setClientSettings(settings);
        }
        writeBrowserClientSettings(settings);
      },
    },
  };
}

export function readLocalApi(): LocalApi | undefined {
  if (typeof window === "undefined") return undefined;
  if (cachedApi) return cachedApi;

  cachedApi = createLocalApi();
  return cachedApi;
}

export function ensureLocalApi(): LocalApi {
  const api = readLocalApi();
  if (!api) {
    throw new Error("Local API not found");
  }
  return api;
}
