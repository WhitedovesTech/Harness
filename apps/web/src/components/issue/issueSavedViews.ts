import * as Schema from "effect/Schema";
import { msg } from "gt-react";
import { SavedViewIdentity } from "@ocean/client-runtime/saved-views";
import { LEGACY_ISSUE_SAVED_VIEWS_STORAGE_KEY } from "@ocean/contracts/legacyNames";

import type { SavedView, SavedViewsKind } from "../SavedViewsMenu";
import {
  issueListPreferences,
  IssueListPreferencesSchema,
  type IssueListPreferences,
} from "./issueListPreferences";

export function issueViewMatches(
  view: SavedView<typeof IssueListPreferencesSchema.Type>,
  preferences: IssueListPreferences,
): boolean {
  const key = (value: IssueListPreferences) => {
    const normalized = issueListPreferences(value);
    return JSON.stringify({
      ...normalized,
      label: normalized.label?.toSorted(),
      hideProjects: normalized.hideProjects?.map((pair) => JSON.stringify(pair)).toSorted(),
    });
  };
  return key(issueListPreferences(view.preferences)) === key(preferences);
}

export const ISSUE_SAVED_VIEWS = {
  storageKey: "ocean.issues.savedViews",
  legacyStorageKey: LEGACY_ISSUE_SAVED_VIEWS_STORAGE_KEY,
  schema: Schema.Array(
    Schema.Struct({ ...SavedViewIdentity.fields, preferences: IssueListPreferencesSchema }),
  ),
  empty: [],
  list: "issue",
  placeholder: msg("Issues Assigned to Me"),
  suggestedName: (preferences) =>
    preferences.who === "assigned" ? msg("Issues Assigned to Me") : "",
  normalize: issueListPreferences,
  matches: issueViewMatches,
} as const satisfies SavedViewsKind<
  IssueListPreferences,
  typeof IssueListPreferencesSchema.Type,
  unknown
>;
