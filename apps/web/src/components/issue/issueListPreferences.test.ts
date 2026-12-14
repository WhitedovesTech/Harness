import { IssueInvolvement, IssueListState } from "@ocean/contracts";
import { LEGACY_ISSUE_LIST_PREFERENCES_STORAGE_KEY } from "@ocean/contracts/legacyNames";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { issueListPreferences } from "./issueListPreferences";

function createStorage(entries: Record<string, string> = {}) {
  const store = new Map(Object.entries(entries));
  return {
    store,
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => void store.set(key, value),
  };
}

afterEach(() => {
  vi.resetModules();
  vi.unstubAllGlobals();
});

describe("issue list preferences written before the rename", () => {
  it("reads the legacy key and saves the validated value under the current key", async () => {
    const storage = createStorage({
      [LEGACY_ISSUE_LIST_PREFERENCES_STORAGE_KEY]: JSON.stringify(
        issueListPreferences({
          who: IssueInvolvement.literals[0],
          status: IssueListState.literals[0],
          q: "old",
        }),
      ),
    });
    vi.stubGlobal("window", { localStorage: storage });
    const { readIssueListPreferences } = await import("./issueListPreferences");

    expect(readIssueListPreferences().q).toBe("old");
    expect(storage.store.has("ocean.issues.preferences")).toBe(true);
  });

  it("prefers the current key when both are present", async () => {
    const storage = createStorage({
      [LEGACY_ISSUE_LIST_PREFERENCES_STORAGE_KEY]: JSON.stringify(
        issueListPreferences({
          who: IssueInvolvement.literals[0],
          status: IssueListState.literals[0],
          q: "old",
        }),
      ),
      "ocean.issues.preferences": JSON.stringify(
        issueListPreferences({
          who: IssueInvolvement.literals[0],
          status: IssueListState.literals[0],
          q: "current",
        }),
      ),
    });
    vi.stubGlobal("window", { localStorage: storage });
    const { readIssueListPreferences } = await import("./issueListPreferences");

    expect(readIssueListPreferences().q).toBe("current");
  });
});
