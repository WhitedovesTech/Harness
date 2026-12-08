import { ProviderDriverKind, ProviderInstanceId, type ServerProvider } from "@ocean/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  isSubscriptionProviderSnapshot,
  quotaTone,
  shortQuotaWindowLabel,
  summarizeProviderQuota,
} from "./ProviderQuotaStrip";

function makeProvider(
  overrides: Partial<ServerProvider> & Pick<ServerProvider, "instanceId" | "driver">,
): ServerProvider {
  return {
    enabled: true,
    installed: true,
    version: "1.0.0",
    status: "ready",
    auth: { status: "authenticated", type: "oauth-personal" },
    checkedAt: "2026-12-03T00:00:00.000Z",
    models: [],
    slashCommands: [],
    ...overrides,
  } as ServerProvider;
}

describe("ProviderQuotaStrip helpers", () => {
  it("formats short window labels for 5h, weekly, monthly, and custom windows", () => {
    expect(
      shortQuotaWindowLabel({
        id: "primary",
        kind: "session",
        label: "5-hour limit",
        windowDurationMins: 300,
      }),
    ).toBe("5h");
    expect(
      shortQuotaWindowLabel({
        id: "secondary",
        kind: "weekly",
        label: "Weekly limit",
        windowDurationMins: 10080,
      }),
    ).toBe("7d");
    expect(
      shortQuotaWindowLabel({
        id: "monthly",
        kind: "monthly",
        label: "Monthly",
      }),
    ).toBe("Mo");
  });

  it("summarizes remaining percentages, tones, and subscription status", () => {
    const now = Date.parse("2026-12-03T10:00:00.000Z");
    const codex = makeProvider({
      instanceId: ProviderInstanceId.make("codex"),
      driver: ProviderDriverKind.make("codex"),
      auth: { status: "authenticated", type: "chatgpt", label: "ChatGPT Team" },
      usageLimits: {
        checkedAt: "2026-12-03T10:00:00.000Z",
        windows: [
          {
            id: "primary",
            kind: "session",
            label: "5-hour limit",
            usedPercent: 18,
            windowDurationMins: 300,
            resetsAt: "2026-12-03T12:30:00.000Z",
          },
          {
            id: "secondary",
            kind: "weekly",
            label: "Weekly limit",
            usedPercent: 85,
            windowDurationMins: 10080,
            resetsAt: "2026-12-07T00:00:00.000Z",
          },
        ],
      },
    });

    const summary = summarizeProviderQuota(codex, now);
    expect(summary.isSubscription).toBe(true);
    expect(summary.lowestRemainingPercent).toBe(15);
    expect(summary.lowestTone).toBe("warning");
    expect(summary.windows.map((w) => [w.shortLabel, w.remainingPercent, w.tone])).toEqual([
      ["5h", 82, "normal"],
      ["7d", 15, "warning"],
    ]);
    expect(quotaTone(10)).toBe("error");
  });

  it("identifies API-key / OpenCode instances as non-subscription", () => {
    expect(
      isSubscriptionProviderSnapshot(
        makeProvider({
          instanceId: ProviderInstanceId.make("antigravity-key"),
          driver: ProviderDriverKind.make("antigravity"),
          auth: { status: "authenticated", type: "gemini-api-key" },
        }),
      ),
    ).toBe(false);
    const local = summarizeProviderQuota(
      makeProvider({
        instanceId: ProviderInstanceId.make("deepseek"),
        driver: ProviderDriverKind.make("deepseek"),
        auth: { status: "authenticated", type: "apikey" },
      }),
      Date.parse("2026-12-03T10:00:00Z"),
    );
    expect(local.windows).toEqual([]);
    expect(local.lowestRemainingPercent).toBeNull();
    expect(local.isSubscription).toBe(false);
    expect(
      isSubscriptionProviderSnapshot(
        makeProvider({
          instanceId: ProviderInstanceId.make("opencode"),
          driver: ProviderDriverKind.make("opencode"),
          auth: { status: "authenticated", type: "local" },
        }),
      ),
    ).toBe(false);
  });
});
