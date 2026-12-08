import { afterEach, describe, expect, it } from "vite-plus/test";

import { isDesktopApp, isElectron, isTauri } from "./env";

type MutableTestWindow = {
  __OCEAN_TAURI__?: boolean;
};

const originalWindow = globalThis.window;

afterEach(() => {
  if (originalWindow === undefined) {
    Reflect.deleteProperty(globalThis, "window");
  } else {
    Object.defineProperty(globalThis, "window", {
      value: originalWindow,
      configurable: true,
      writable: true,
    });
    Reflect.deleteProperty(originalWindow as unknown as MutableTestWindow, "__OCEAN_TAURI__");
  }
});

describe("desktop shell detection", () => {
  it("reports web when neither Electron nor Tauri globals exist", () => {
    Object.defineProperty(globalThis, "window", {
      value: {} as Window,
      configurable: true,
      writable: true,
    });

    expect(isElectron).toBe(false);
    expect(isTauri()).toBe(false);
    expect(isDesktopApp()).toBe(false);
  });

  it("treats window.__OCEAN_TAURI__ === true as a Tauri desktop app", () => {
    Object.defineProperty(globalThis, "window", {
      value: { __OCEAN_TAURI__: true } as unknown as Window,
      configurable: true,
      writable: true,
    });

    expect(isTauri()).toBe(true);
    expect(isDesktopApp()).toBe(true);
  });
});
