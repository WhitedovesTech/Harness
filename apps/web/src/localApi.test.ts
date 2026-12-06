import { type ConfirmDialogOptions, type ContextMenuItem } from "@ocean/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

const showContextMenuFallbackMock =
  vi.fn<
    <T extends string>(
      items: readonly ContextMenuItem<T>[],
      position?: { x: number; y: number },
    ) => Promise<T | null>
  >();
const dismissContextMenuMock = vi.fn<() => void>();

const requestConfirmDialogMock =
  vi.fn<(message: string, options?: ConfirmDialogOptions) => Promise<boolean> | undefined>();

vi.mock("./contextMenuFallback", () => ({
  showContextMenuFallback: showContextMenuFallbackMock,
  dismissContextMenu: dismissContextMenuMock,
}));

vi.mock("./confirmDialog", () => ({
  requestConfirmDialog: requestConfirmDialogMock,
}));

function createLocalStorageStub(): Storage {
  const values = new Map<string, string>();
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => {
      values.set(key, value);
    },
    removeItem: (key) => {
      values.delete(key);
    },
    clear: () => values.clear(),
    key: (index) => [...values.keys()][index] ?? null,
    get length() {
      return values.size;
    },
  };
}

function testWindow(): Window & typeof globalThis {
  return globalThis.window ?? (globalThis as unknown as Window & typeof globalThis);
}

beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
  if (globalThis.window === undefined) {
    Object.defineProperty(globalThis, "window", {
      configurable: true,
      value: globalThis,
    });
  }
  Reflect.deleteProperty(testWindow(), "desktopBridge");
  Reflect.deleteProperty(testWindow(), "__OCEAN_TAURI__");
  Reflect.deleteProperty(testWindow(), "__TAURI_INTERNALS__");
  Object.defineProperty(testWindow(), "localStorage", {
    configurable: true,
    value: createLocalStorageStub(),
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("LocalApi", () => {
  it("fails closed in a browser when no themed host is available", async () => {
    requestConfirmDialogMock.mockReturnValue(undefined);
    const { createLocalApi } = await import("./localApi");

    await expect(createLocalApi().dialogs.confirm("Delete this thread?")).resolves.toBe(false);
  });

  it("uses the Tauri folder picker inside the Tauri shell", async () => {
    const invoke = vi.fn().mockResolvedValue("C:\\projects\\ocean");
    Object.assign(testWindow() as unknown as Record<string, unknown>, {
      __OCEAN_TAURI__: true,
      __TAURI_INTERNALS__: { invoke },
    });
    const { canPickLocalFolder, createLocalApi } = await import("./localApi");

    expect(canPickLocalFolder()).toBe(true);
    await expect(
      createLocalApi().dialogs.pickFolder({ initialPath: "C:\\projects" }),
    ).resolves.toBe("C:\\projects\\ocean");
    expect(invoke).toHaveBeenCalledWith("pick_folder", { initialPath: "C:\\projects" });
  });

  it("does not fall back to the local server when window.open returns null in plain web", async () => {
    const openSpy = vi.fn().mockReturnValue(null);
    const fetchSpy = vi.fn();
    Object.assign(testWindow() as unknown as Record<string, unknown>, {
      open: openSpy,
      location: { hostname: "localhost" },
    });
    vi.stubGlobal("fetch", fetchSpy);
    const { createLocalApi } = await import("./localApi");

    await expect(
      createLocalApi().shell.openExternal("https://example.com/oauth"),
    ).resolves.toBeUndefined();
    expect(openSpy).toHaveBeenCalledWith(
      "https://example.com/oauth",
      "_blank",
      "noopener,noreferrer",
    );
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("falls back to the local server in Tauri when invoke open_external_url fails", async () => {
    const invoke = vi.fn().mockRejectedValue(new Error("tauri invoke failed"));
    const fetchSpy = vi.fn().mockResolvedValue({ ok: true });
    Object.assign(testWindow() as unknown as Record<string, unknown>, {
      __OCEAN_TAURI__: true,
      __TAURI_INTERNALS__: { invoke },
    });
    vi.stubGlobal("fetch", fetchSpy);
    const { createLocalApi } = await import("./localApi");

    await expect(
      createLocalApi().shell.openExternal("https://example.com/oauth"),
    ).resolves.toBeUndefined();
    expect(invoke).toHaveBeenCalledWith("open_external_url", {
      url: "https://example.com/oauth",
    });
    expect(fetchSpy).toHaveBeenCalledWith("/api/shell/open-external", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url: "https://example.com/oauth" }),
      credentials: "include",
    });
  });
});
