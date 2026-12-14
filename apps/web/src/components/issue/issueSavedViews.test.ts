import { describe, expect, it } from "vite-plus/test";

import * as Schema from "effect/Schema";

import { EnvironmentId, ProjectId } from "@ocean/contracts";
import { LEGACY_ISSUE_SAVED_VIEWS_STORAGE_KEY } from "@ocean/contracts/legacyNames";

import { issueListPreferences, IssueListPreferencesSchema } from "./issueListPreferences";
import { ISSUE_SAVED_VIEWS, issueViewMatches } from "./issueSavedViews";

const decodePreferences = Schema.decodeOption(IssueListPreferencesSchema);

const preferences = {
  who: "assigned",
  status: "open",
  hideProjects: [
    [EnvironmentId.make("env-1"), ProjectId.make("project-1")],
    [EnvironmentId.make("env-1"), ProjectId.make("project-2")],
  ],
  host: "github.com",
  q: "crash",
  label: ["bug", "priority"],
  assignee: "octocat",
  order: "created",
} as const;
const view = { id: "mine", name: "Issues Assigned to Me", preferences };

describe("saved issue views", () => {
  it("matches regardless of label order", () => {
    expect(issueViewMatches(view, { ...preferences, label: ["priority", "bug"], q: "crash" })).toBe(
      true,
    );
    expect(issueViewMatches(view, { ...preferences, assignee: undefined })).toBe(false);
    expect(issueViewMatches(view, { ...preferences, label: ["bug"] })).toBe(false);
    expect(
      issueViewMatches(view, {
        ...preferences,
        hideProjects: preferences.hideProjects.toReversed(),
      }),
    ).toBe(true);
    expect(issueViewMatches(view, { ...preferences, hideProjects: undefined })).toBe(false);
  });

  it("keeps a selection of every project within what it reads back", () => {
    const many = Array.from(
      { length: 1_001 },
      (_, index) => [EnvironmentId.make("env-1"), ProjectId.make(`project-${index}`)] as const,
    );
    const stored = issueListPreferences({ ...preferences, hideProjects: many });
    const restored = decodePreferences(stored);
    expect(restored._tag === "Some" && restored.value.hideProjects).toEqual(many.slice(0, 1_000));
  });
});

describe("saved issue view storage", () => {
  it("writes the current key and reads the pre-rename key only as a fallback", () => {
    expect(ISSUE_SAVED_VIEWS.storageKey).toBe("ocean.issues.savedViews");
    expect(ISSUE_SAVED_VIEWS.legacyStorageKey).toBe(LEGACY_ISSUE_SAVED_VIEWS_STORAGE_KEY);
  });
});
