import { isTauri } from "./env";

type WindowCommand = "close" | "is_maximized" | "minimize" | "start_dragging" | "toggle_maximize";

const tauriHost = () =>
  window as Window & {
    __OCEAN_TAURI_FRAME__?: boolean;
    __TAURI_INTERNALS__?: {
      invoke(command: string, args?: Record<string, unknown>): Promise<unknown>;
      transformCallback?(callback: (event: { payload: unknown }) => void): number;
      metadata?: { currentWindow?: { label?: string } };
    };
  };

export function hasTauriFrame(): boolean {
  return isTauri() && tauriHost().__OCEAN_TAURI_FRAME__ === true;
}

export function invokeTauriWindow(command: WindowCommand) {
  return tauriHost().__TAURI_INTERNALS__?.invoke(`plugin:window|${command}`);
}

function isEditable(event: Event): boolean {
  return event
    .composedPath()
    .some(
      (element) =>
        element instanceof HTMLElement &&
        (element.isContentEditable || element.matches("input, textarea")),
    );
}

export function initializeTauriWindow(): void {
  if (!isTauri()) return;

  document.documentElement.dataset.tauri = "true";
  if (hasTauriFrame()) {
    const root = document.documentElement;
    root.dataset.tauriFrame = "true";
    let pendingResize = 0;
    const updateMaximized = () => {
      void invokeTauriWindow("is_maximized")?.then((maximized) => {
        root.toggleAttribute("data-tauri-maximized", maximized === true);
      });
    };
    updateMaximized();
    window.addEventListener("resize", () => {
      window.clearTimeout(pendingResize);
      pendingResize = window.setTimeout(updateMaximized, 80);
    });
    window.addEventListener("mousedown", (event) => {
      if (event.button !== 0 || event.clientY >= 36 || !(event.target instanceof Element)) return;
      if (event.target.closest("button, a, input, [role=button], [role=tab], [contenteditable]")) {
        return;
      }
      const header = event.target.closest("header, .drag-region, [data-tauri-drag]");
      if (!header || header.getBoundingClientRect().top > 4) return;
      event.preventDefault();
      void invokeTauriWindow(event.detail === 2 ? "toggle_maximize" : "start_dragging");
    });
  }
  window.addEventListener("contextmenu", (event) => event.preventDefault());
  window.addEventListener("keydown", (event) => {
    if (
      (event.key === "Backspace" ||
        (event.altKey && (event.key === "ArrowLeft" || event.key === "ArrowRight"))) &&
      !isEditable(event)
    ) {
      event.preventDefault();
    }
  });
  for (const type of ["mouseup", "auxclick"] as const) {
    window.addEventListener(type, (event) => {
      if (event.button === 3 || event.button === 4) event.preventDefault();
    });
  }
  window.addEventListener("dragover", (event) => {
    const { dataTransfer } = event;
    if (event.defaultPrevented || !dataTransfer) return;
    const { types } = dataTransfer;
    if ((types.includes("Files") || types.includes("text/uri-list")) && !isEditable(event)) {
      event.preventDefault();
      dataTransfer.dropEffect = "none";
    }
  });
  window.addEventListener("drop", (event) => {
    if (!isEditable(event)) event.preventDefault();
  });

  const root = document.getElementById("root");
  if (!root) return;
  // A pop-out window is shown by the shell when it opens; only the main window asks to be shown.
  if (isPopoutWindow()) return;
  const observer = new MutationObserver(() => {
    // The first React commit can be empty while the first-run gate resolves.
    if (!root.querySelector("#boot-error, main, h1, button:not([data-tauri-caption-button])"))
      return;
    observer.disconnect();
    const bridge = tauriHost().__TAURI_INTERNALS__;
    if (hasTauriFrame() && root.querySelector("[data-tauri-caption-button]")) {
      void bridge?.invoke("show_main_window", { customFrame: true });
    } else {
      void bridge?.invoke("show_main_window");
    }
  });
  observer.observe(root, { childList: true, subtree: true });
}

/** True when the shell can register a global shortcut, so Beast Mode's kill switch works unfocused. */
export function hasTauriBeastModeHotkey(): boolean {
  return isTauri() && tauriHost().__TAURI_INTERNALS__ !== undefined;
}

/** Arms or disarms the shell's global kill-switch shortcut for the local server's Beast Mode. */
export function setTauriBeastModeHotkey(enabled: boolean): Promise<unknown> | undefined {
  return tauriHost().__TAURI_INTERNALS__?.invoke("set_beast_mode_hotkey", { enabled });
}

/** True in a window that shows one tab, which the main window opened. */
function isPopoutWindow(): boolean {
  return window.location.pathname.startsWith("/popout/");
}

export type TauriPopoutCommand = "popout_open" | "popout_set_always_on_top" | "popout_close";

export function invokeTauriPopout(
  command: TauriPopoutCommand,
  args: Record<string, unknown>,
): Promise<unknown> | undefined {
  return tauriHost().__TAURI_INTERNALS__?.invoke(command, args);
}

/** This window's name in the shell, which names a pop-out. */
export function tauriWindowLabel(): string | null {
  return tauriHost().__TAURI_INTERNALS__?.metadata?.currentWindow?.label ?? null;
}

/** Listens to a shell event, as the Tauri event plugin does; returns how to stop. */
export function listenToTauriEvent(event: string, handler: (payload: unknown) => void): () => void {
  const bridge = tauriHost().__TAURI_INTERNALS__;
  if (!isTauri() || bridge?.transformCallback === undefined) return () => {};
  let eventId: number | undefined;
  let stopped = false;
  const unlisten = () =>
    void bridge.invoke("plugin:event|unlisten", { event, eventId }).catch(() => {});
  void bridge
    .invoke("plugin:event|listen", {
      event,
      target: { kind: "Any" },
      handler: bridge.transformCallback((message) => handler(message.payload)),
    })
    .then((id) => {
      eventId = typeof id === "number" ? id : undefined;
      if (stopped) unlisten();
    })
    .catch(() => {});
  return () => {
    stopped = true;
    if (eventId !== undefined) unlisten();
  };
}
