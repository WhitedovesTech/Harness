import { EnvironmentId } from "@ocean/contracts";
import { describe, expect, it } from "vite-plus/test";

import { folderDropTarget } from "./folderDrop";

const environmentId = EnvironmentId.make("saved-local");
const thinClient = {
  localEnvironmentDisabled: true,
  environmentId,
  primaryEnvironmentId: null,
};

describe("folderDropTarget", () => {
  it.each([
    [
      "the bundled primary",
      { ...thinClient, localEnvironmentDisabled: false, primaryEnvironmentId: environmentId },
      "local",
    ],
    ["a saved server", thinClient, "remote"],
    [
      "the primary while its local environment is disabled",
      { ...thinClient, primaryEnvironmentId: environmentId },
      "remote",
    ],
  ] as const)("targets %s", (_name, input, expected) => {
    expect(folderDropTarget(input)).toEqual(expected);
  });
});
