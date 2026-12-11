import type { EnvironmentId } from "@ocean/contracts";
import { describe, expect, it } from "vite-plus/test";

import { selectAccountGateEnvironment } from "./OceanAccount.logic";

const env = (
  environmentId: string,
  connectionAccountRequired?: true,
): { environmentId: EnvironmentId; connectionAccountRequired?: true } => ({
  environmentId: environmentId as EnvironmentId,
  ...(connectionAccountRequired ? { connectionAccountRequired } : {}),
});

describe("selectAccountGateEnvironment", () => {
  it("never blocks the app for a signed-out account on a current host", () => {
    expect(selectAccountGateEnvironment([env("a")], new Set())).toBeUndefined();
    expect(selectAccountGateEnvironment([env("a"), env("b")], new Set())).toBeUndefined();
    expect(selectAccountGateEnvironment([], new Set())).toBeUndefined();
  });

  it("blocks only for an older host that refused this device while signed out", () => {
    const blocked = env("b", true);
    expect(selectAccountGateEnvironment([env("a"), blocked], new Set())).toBe(blocked);
  });

  it("stays dismissed after the user continues without signing in", () => {
    const blocked = env("b", true);
    expect(
      selectAccountGateEnvironment([blocked], new Set([blocked.environmentId])),
    ).toBeUndefined();
    // Dismissing one host does not dismiss another blocked host.
    const other = env("c", true);
    expect(selectAccountGateEnvironment([blocked, other], new Set([blocked.environmentId]))).toBe(
      other,
    );
  });
});
