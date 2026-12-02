import { assert, it } from "@effect/vitest";

import {
  repositoryPathFromRemoteUrl,
  transportSafeSourceControlErrorValue,
} from "./SourceControlProvider.ts";

it("removes URL credentials, query parameters, and fragments from error transport values", () => {
  assert.strictEqual(
    transportSafeSourceControlErrorValue(
      "https://user:secret@example.test/org/repo/pull/42?token=secret#discussion",
    ),
    "https://example.test/org/repo/pull/42",
  );
});

it.each([
  ["git@github.com:T3Tools/ocean.git", "T3Tools/ocean"],
  ["github.com:T3Tools/ocean.git", "T3Tools/ocean"],
  ["gitlab.com:T3Tools/platform/ocean", "T3Tools/platform/ocean"],
  ["https://github.com/T3Tools/ocean.git", "T3Tools/ocean"],
  ["https://github.com/T3Tools/ocean.git?view=compact", "T3Tools/ocean"],
  ["https://github.com/T3Tools/ocean.git#section", "T3Tools/ocean"],
  ["C:/repos/ocean", null],
])("reads the repository path of %s", (remoteUrl, expected) => {
  assert.strictEqual(repositoryPathFromRemoteUrl(remoteUrl), expected);
});
