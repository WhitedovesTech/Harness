import { expect, it, vi } from "vite-plus/test";

import { initializeTauriWindow } from "./tauriWindow";

it("suppresses webview defaults only inside Tauri and lets Ocean handle the events", async () => {
  const surface = document.createElement("div");
  surface.id = "root";
  const input = document.createElement("input");
  surface.append(input);
  document.body.append(surface);

  const preventsDefault = (target: EventTarget, event: Event) => !target.dispatchEvent(event);
  const contextMenu = () => new MouseEvent("contextmenu", { bubbles: true, cancelable: true });
  const key = (name: string, modifiers: KeyboardEventInit = {}) =>
    new KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true, ...modifiers });
  const drop = () => new DragEvent("drop", { bubbles: true, cancelable: true });
  const linkDragOver = () => {
    const dataTransfer = new DataTransfer();
    dataTransfer.setData("text/uri-list", "https://example.invalid");
    return new DragEvent("dragover", { bubbles: true, cancelable: true, dataTransfer });
  };

  const addEventListener = window.addEventListener.bind(window);
  const listeners: Array<[string, EventListenerOrEventListenerObject]> = [];
  using _listeners = vi.spyOn(window, "addEventListener").mockImplementation((type, listener) => {
    listeners.push([type, listener]);
    addEventListener(type, listener);
  });
  const onContextMenu = vi.fn();
  const onDrop = vi.fn();
  const invoke = vi.fn().mockResolvedValue(undefined);
  surface.addEventListener("contextmenu", onContextMenu);
  surface.addEventListener("drop", onDrop);

  try {
    vi.stubGlobal("__OCEAN_TAURI__", undefined);
    initializeTauriWindow();
    expect(preventsDefault(surface, contextMenu())).toBe(false);
    expect(preventsDefault(surface, key("ArrowLeft", { altKey: true }))).toBe(false);
    expect(preventsDefault(surface, linkDragOver())).toBe(false);
    expect(preventsDefault(surface, drop())).toBe(false);
    expect(document.documentElement.dataset.tauri).toBeUndefined();

    vi.stubGlobal("__OCEAN_TAURI__", true);
    vi.stubGlobal("__TAURI_INTERNALS__", { invoke });
    initializeTauriWindow();
    surface.append(document.createElement("div"));
    await Promise.resolve();
    expect(invoke).not.toHaveBeenCalled();
    surface.append(document.createElement("main"));
    await Promise.resolve();
    expect(invoke).toHaveBeenCalledExactlyOnceWith("show_main_window");
    expect(document.documentElement.dataset.tauri).toBe("true");
    expect(preventsDefault(surface, contextMenu())).toBe(true);
    expect(preventsDefault(surface, key("ArrowLeft", { altKey: true }))).toBe(true);
    expect(preventsDefault(surface, key("Backspace"))).toBe(true);
    expect(preventsDefault(input, key("Backspace"))).toBe(false);
    expect(preventsDefault(input, key("v", { ctrlKey: true }))).toBe(false);
    expect(preventsDefault(surface, linkDragOver())).toBe(true);
    expect(preventsDefault(surface, drop())).toBe(true);
    expect(preventsDefault(input, drop())).toBe(false);
    expect(
      preventsDefault(
        surface,
        new MouseEvent("auxclick", { button: 3, bubbles: true, cancelable: true }),
      ),
    ).toBe(true);
    expect(onContextMenu).toHaveBeenCalledTimes(2);
    expect(onDrop).toHaveBeenCalledTimes(3);
  } finally {
    for (const [type, listener] of listeners) window.removeEventListener(type, listener);
    vi.unstubAllGlobals();
    delete document.documentElement.dataset.tauri;
    surface.remove();
  }
});
