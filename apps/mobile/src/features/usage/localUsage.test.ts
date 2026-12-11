import { describe, expect, it } from "vite-plus/test";
import {
  resolveUsageBudget,
  usageBudgetTargetId,
  usageProviderKindForDriver,
} from "@ocean/shared/usageBudgets";
import { providerColors } from "./providerColors";

describe("local provider usage", () => {
  it("maps the newly supported drivers and supplies colors in both themes", () => {
    expect(
      ["antigravity", "opencode", "deepseek", "kiro", "acpRegistry"].map(
        usageProviderKindForDriver,
      ),
    ).toEqual(["antigravity", "opencode", "deepseek", "kiro", "acp"]);
    for (const theme of ["light", "dark"] as const) {
      for (const kind of ["antigravity", "opencode", "deepseek", "kiro", "acp"] as const)
        expect(providerColors(theme)[kind]).toBeTruthy();
    }
  });

  it("resolves an enabled model budget from the selected model's usage", () => {
    const summary = {
      timeZone: "UTC",
      buckets: [
        {
          day: "2026-08-02",
          provider: "deepseek",
          model: "chat",
          totals: {
            uncachedInputTokens: 70,
            cachedInputTokens: 10,
            cacheCreationTokens: 0,
            outputTokens: 20,
            reasoningTokens: 0,
          },
          costUsd: 1,
        },
      ],
    } as unknown as Parameters<typeof resolveUsageBudget>[1][number];
    const progress = resolveUsageBudget(
      { period: "daily", metric: "tokens", limit: 200, enabled: true },
      [summary],
      { driver: "deepseek", model: "chat" },
      Date.parse("2026-08-02T12:00:00Z"),
    );
    expect(usageBudgetTargetId("deepseek", "chat")).toBe("deepseek:chat");
    expect(progress.used).toBe(100);
    expect(progress.remainingPercent).toBe(50);
  });
});
