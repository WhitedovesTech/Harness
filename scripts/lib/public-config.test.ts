// @effect-diagnostics nodeBuiltinImport:off - Tests exercise root env file precedence directly.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { loadRepoEnv } from "./public-config.ts";

const temporaryDirectories: string[] = [];

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    NodeFS.rmSync(directory, { recursive: true, force: true });
  }
});

describe("loadRepoEnv", () => {
  it("applies process, root local, and root precedence in that order", () => {
    const repoRoot = makeTemporaryDirectory();
    NodeFS.writeFileSync(
      NodePath.join(repoRoot, ".env"),
      "OCEAN_ENV_PRECEDENCE=root\nOCEAN_ROOT_ONLY=root-only\n",
    );
    NodeFS.writeFileSync(NodePath.join(repoRoot, ".env.local"), "OCEAN_ENV_PRECEDENCE=local\n");

    expect(loadRepoEnv({ baseEnv: {}, repoRoot })).toMatchObject({
      OCEAN_ENV_PRECEDENCE: "local",
      OCEAN_ROOT_ONLY: "root-only",
    });
    expect(
      loadRepoEnv({ baseEnv: { OCEAN_ENV_PRECEDENCE: "process" }, repoRoot }).OCEAN_ENV_PRECEDENCE,
    ).toBe("process");
  });
});

function makeTemporaryDirectory() {
  const directory = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "ocean-public-config-"));
  temporaryDirectories.push(directory);
  return directory;
}
