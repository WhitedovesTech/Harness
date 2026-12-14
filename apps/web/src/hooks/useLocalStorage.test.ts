import * as Schema from "effect/Schema";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

function createStorage(overrides: Partial<Storage> = {}): Storage {
  const store = new Map<string, string>();
  return {
    clear: () => store.clear(),
    getItem: (key) => store.get(key) ?? null,
    key: (index) => [...store.keys()][index] ?? null,
    get length() {
      return store.size;
    },
    removeItem: (key) => {
      store.delete(key);
    },
    setItem: (key, value) => {
      store.set(key, value);
    },
    ...overrides,
  };
}

afterEach(() => {
  vi.resetModules();
  vi.unstubAllGlobals();
});

describe("local storage errors", () => {
  it("retries when access to browser storage becomes available", async () => {
    const storage = createStorage();
    storage.setItem("read-key", JSON.stringify("saved value"));
    let blocked = true;
    vi.stubGlobal("window", {
      get localStorage() {
        if (blocked) throw new Error("storage unavailable");
        return storage;
      },
    });
    const { getLocalStorageItem, LocalStorageOperationError } = await import("./useLocalStorage");

    expect(() => getLocalStorageItem("read-key", Schema.String)).toThrow(
      LocalStorageOperationError,
    );
    blocked = false;
    expect(getLocalStorageItem("read-key", Schema.String)).toBe("saved value");
  });
});

describe("legacy key fallback", () => {
  const schema = Schema.Array(Schema.String);
  const legacyKey = "ocean.legacy.views";
  const currentKey = "ocean.views";

  it("reads the legacy key only while the current key is absent", async () => {
    const storage = createStorage();
    storage.setItem(legacyKey, JSON.stringify(["old"]));
    vi.stubGlobal("window", { localStorage: storage, dispatchEvent: () => true });
    const { getLocalStorageItem, writeLocalStorageValue } = await import("./useLocalStorage");

    expect(getLocalStorageItem(currentKey, schema, legacyKey)).toEqual(["old"]);
    writeLocalStorageValue(currentKey, ["new"], [], schema, legacyKey);
    expect(getLocalStorageItem(currentKey, schema, legacyKey)).toEqual(["new"]);
    expect(storage.getItem(legacyKey)).toBe(JSON.stringify(["old"]));
  });

  it("builds an update from the legacy value rather than the initial value", async () => {
    const storage = createStorage();
    storage.setItem(legacyKey, JSON.stringify(["old"]));
    vi.stubGlobal("window", { localStorage: storage, dispatchEvent: () => true });
    const { getLocalStorageItem, writeLocalStorageValue } = await import("./useLocalStorage");

    writeLocalStorageValue(currentKey, (current) => [...current, "added"], [], schema, legacyKey);
    expect(getLocalStorageItem(currentKey, schema)).toEqual(["old", "added"]);
  });
});
