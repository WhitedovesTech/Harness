import type { EnvironmentId, UsageSummary } from "@ocean/contracts";
import { describe, expect, it } from "vite-plus/test";

import { localUsagePhase, type EnvironmentUsageStatus } from "./usage";

const ENVIRONMENT = "env-1" as EnvironmentId;
const ANSWERED = { buckets: [] } as unknown as UsageSummary;

function status(overrides: Partial<EnvironmentUsageStatus> = {}): EnvironmentUsageStatus {
  return {
    environmentId: ENVIRONMENT,
    label: "Local",
    isPending: false,
    canReadDiagnostics: true,
    isConnected: true,
    error: null,
    summary: null,
    ...overrides,
  };
}

describe("localUsagePhase", () => {
  it("is loading while the first scan has not answered and has not failed", () => {
    expect(localUsagePhase([status()], false)).toBe("loading");
    expect(localUsagePhase([status({ isPending: true })], false)).toBe("loading");
  });

  it("is empty once a finished scan has no tokens or cost", () => {
    expect(localUsagePhase([status({ summary: ANSWERED })], false)).toBe("empty");
  });

  it("is ready only when a scan reported usage", () => {
    expect(localUsagePhase([status({ summary: ANSWERED })], true)).toBe("ready");
  });

  it("treats an unavailable environment as empty rather than loading", () => {
    expect(localUsagePhase([status({ error: "This environment is not connected." })], false)).toBe(
      "empty",
    );
  });
});
