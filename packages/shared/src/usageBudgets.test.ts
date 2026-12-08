import { UsageDay, type UsageBucket, type UsageSummary } from "@ocean/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  resolveUsageBudget,
  summarizeLocalUsage,
  usageBudgetPeriodBounds,
  usageBudgetTargetId,
  usageProviderKindForDriver,
} from "./usageBudgets.ts";

function bucket(input: {
  readonly day: string;
  readonly hourStart?: string;
  readonly provider?: UsageBucket["provider"];
  readonly model?: string;
  readonly input?: number;
  readonly output?: number;
  readonly costUsd?: number;
}): UsageBucket {
  return {
    day: UsageDay.make(input.day),
    ...(input.hourStart === undefined ? {} : { hourStart: input.hourStart }),
    provider: input.provider ?? "deepseek",
    model: input.model ?? "deepseek-chat",
    totals: {
      uncachedInputTokens: input.input ?? 100,
      cachedInputTokens: 20,
      cacheCreationTokens: 10,
      outputTokens: input.output ?? 50,
      reasoningTokens: 5,
    },
    costUsd: input.costUsd ?? 0.25,
    cacheSavingsUsd: 0,
    costSource: "modelPriced",
    records: 1,
    unpricedRecords: 0,
    sessions: 1,
  };
}

function summary(...buckets: UsageBucket[]): Pick<UsageSummary, "buckets" | "timeZone"> {
  return { timeZone: "UTC", buckets };
}

describe("usageBudgets", () => {
  it("maps drivers to usage kinds and stable target ids", () => {
    expect(usageProviderKindForDriver("claudeAgent")).toBe("claude");
    expect(usageProviderKindForDriver("acpRegistry")).toBe("acp");
    expect(usageProviderKindForDriver("unknown")).toBeNull();
    expect(usageBudgetTargetId("antigravity", "gemini-pro")).toBe("antigravity:gemini-pro");
  });

  it("summarizes model totals without double-counting daily and hourly reads", () => {
    const result = summarizeLocalUsage(
      [
        summary(
          bucket({ day: "2026-08-01" }),
          bucket({ day: "2026-08-02" }),
          bucket({ day: "2026-08-02", model: "deepseek-reasoner", costUsd: 2 }),
        ),
        summary(
          bucket({ day: "2026-08-02", hourStart: "2026-08-02T10:00:00Z", input: 7, output: 3 }),
        ),
      ],
      { provider: "deepseek" },
    );
    expect(result.totalTokens).toBe(400);
    expect(result.costUsd).toBe(2.5);
    expect(result.models.map((model) => model.model)).toEqual([
      "deepseek-chat",
      "deepseek-reasoner",
    ]);
  });

  it("uses calendar periods and rolling five-hour windows", () => {
    const now = Date.parse("2026-08-02T12:30:00Z");
    expect(usageBudgetPeriodBounds("5h", now, "UTC")).toEqual({
      startedAtMs: Date.parse("2026-08-02T10:00:00Z"),
      resetsAtMs: Date.parse("2026-08-02T15:00:00Z"),
    });
    expect(usageBudgetPeriodBounds("weekly", now, "UTC")).toEqual({
      startedAtMs: Date.parse("2026-07-27T00:00:00Z"),
      resetsAtMs: Date.parse("2026-08-03T00:00:00Z"),
    });
    expect(usageBudgetPeriodBounds("monthly", now, "UTC").resetsAtMs).toBe(
      Date.parse("2026-09-01T00:00:00Z"),
    );
  });

  it("computes headroom, pace, reset, and warning tones from local buckets", () => {
    const progress = resolveUsageBudget(
      { period: "daily", metric: "tokens", limit: 500, enabled: true },
      [summary(bucket({ day: "2026-08-02", input: 300, output: 100 }))],
      { driver: "deepseek" },
      Date.parse("2026-08-02T12:00:00Z"),
    );
    expect(progress).toMatchObject({
      used: 430,
      remaining: 70,
      usedPercent: 86,
      remainingPercent: 14,
      pace: "ahead",
      paceRemainingPercent: 50,
      tone: "warning",
      resetsAt: "2026-08-03T00:00:00.000Z",
    });
  });

  it("supports API-cost budgets and per-model filtering", () => {
    const progress = resolveUsageBudget(
      { period: "monthly", metric: "costUsd", limit: 2, enabled: true },
      [
        summary(
          bucket({ day: "2026-08-02", model: "deepseek-chat", costUsd: 1.9 }),
          bucket({ day: "2026-08-02", model: "deepseek-reasoner", costUsd: 10 }),
        ),
      ],
      { driver: "deepseek", model: "deepseek-chat" },
      Date.parse("2026-08-02T12:00:00Z"),
    );
    expect(progress.used).toBe(1.9);
    expect(progress.remainingPercent).toBe(5);
    expect(progress.tone).toBe("error");
  });
});
