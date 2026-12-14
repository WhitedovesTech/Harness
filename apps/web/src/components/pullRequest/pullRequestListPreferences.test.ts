import { PullRequestInvolvement, PullRequestListState } from "@ocean/contracts";
import { LEGACY_PULL_REQUEST_LIST_PREFERENCES_STORAGE_KEY } from "@ocean/contracts/legacyNames";
import { describe, expect, it } from "vite-plus/test";

import {
  pullRequestListPreferences,
  readPullRequestListPreferences,
  writePullRequestListPreferences,
} from "./pullRequestListPreferences";

const withQuery = (q: string) =>
  pullRequestListPreferences({
    involvement: PullRequestInvolvement.literals[0],
    state: PullRequestListState.literals[0],
    q,
  });

function createStorage(entries: Record<string, string> = {}) {
  const store = new Map(Object.entries(entries));
  return {
    store,
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => void store.set(key, value),
  };
}

describe("pull request list preferences written before the rename", () => {
  it("reads the legacy key, then saves the value under the current key", () => {
    const saved = JSON.stringify(withQuery("legacy"));
    const storage = createStorage({ [LEGACY_PULL_REQUEST_LIST_PREFERENCES_STORAGE_KEY]: saved });

    expect(readPullRequestListPreferences(storage).q).toBe("legacy");
    const current = storage.store.get("ocean.pullRequests.preferences");
    expect(current).toBeDefined();
    expect(JSON.parse(current!).q).toBe("legacy");
  });

  it("prefers the current key when both are present", () => {
    const legacy = JSON.stringify(withQuery("legacy"));
    const storage = createStorage({
      [LEGACY_PULL_REQUEST_LIST_PREFERENCES_STORAGE_KEY]: legacy,
    });
    writePullRequestListPreferences(withQuery("current"), storage);

    expect(readPullRequestListPreferences(storage).q).toBe("current");
  });
});
