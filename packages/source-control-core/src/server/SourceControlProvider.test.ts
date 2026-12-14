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
  ["git@github.com:OceanTools/ocean.git", "OceanTools/ocean"],
  ["github.com:OceanTools/ocean.git", "OceanTools/ocean"],
  ["gitlab.com:OceanTools/platform/ocean", "OceanTools/platform/ocean"],
  ["https://github.com/OceanTools/ocean.git", "OceanTools/ocean"],
  ["https://github.com/OceanTools/ocean.git?view=compact", "OceanTools/ocean"],
  ["https://github.com/OceanTools/ocean.git#section", "OceanTools/ocean"],
  ["C:/repos/ocean", null],
])("reads the repository path of %s", (remoteUrl, expected) => {
  assert.strictEqual(repositoryPathFromRemoteUrl(remoteUrl), expected);
});
