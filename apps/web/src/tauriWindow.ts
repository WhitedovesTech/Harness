import { isTauri } from "./env";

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
  const observer = new MutationObserver(() => {
    // The first React commit can be empty while the first-run gate resolves.
    if (!root.querySelector("#boot-error, main, h1, button")) return;
    observer.disconnect();
    const { __TAURI_INTERNALS__: bridge } = window as Window & {
      __TAURI_INTERNALS__?: { invoke(command: string): Promise<unknown> };
    };
    void bridge?.invoke("show_main_window");
  });
  observer.observe(root, { childList: true, subtree: true });
}
