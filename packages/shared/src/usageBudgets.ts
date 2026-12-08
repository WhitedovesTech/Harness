import {
  type UsageBudget,
  type UsageBudgetPeriod,
  type UsageBucket,
  type UsageProviderKind,
  type UsageSummary,
  type UsageTokenTotals,
} from "@ocean/contracts";
import * as DateTime from "effect/DateTime";

import type { LimitPace } from "./usageLimits.ts";

export type UsageBudgetTone = "normal" | "warning" | "error";

export interface LocalModelUsage {
  readonly model: string;
  readonly totalTokens: number;
  readonly costUsd: number;
}

export interface LocalUsageTotals extends UsageTokenTotals {
  readonly totalTokens: number;
  readonly costUsd: number;
  readonly models: readonly LocalModelUsage[];
}

export interface UsageBudgetProgress {
  readonly used: number;
  readonly limit: number;
  readonly remaining: number;
  readonly usedPercent: number;
  readonly remainingPercent: number;
  readonly pace: LimitPace;
  readonly paceRemainingPercent: number;
  readonly tone: UsageBudgetTone;
  readonly startedAt: string;
  readonly resetsAt: string;
}

const FIVE_HOURS_MS = 5 * 60 * 60 * 1000;
const EMPTY_TOTALS: UsageTokenTotals = {
  uncachedInputTokens: 0,
  cachedInputTokens: 0,
  cacheCreationTokens: 0,
  outputTokens: 0,
  reasoningTokens: 0,
};

export function usageProviderKindForDriver(driver: string): UsageProviderKind | null {
  if (driver === "claudeAgent") return "claude";
  if (driver === "acpRegistry") return "acp";
  switch (driver) {
    case "claude":
    case "codex":
    case "grok":
    case "cursor":
    case "opencode":
    case "antigravity":
    case "deepseek":
    case "kiro":
    case "pi":
    case "muse":
      return driver;
    default:
      return null;
  }
}

export function usageBudgetTargetId(driver: string, model?: string): string {
  return model === undefined ? driver : `${driver}:${model}`;
}

function zonedDay(day: string, timeZone: string): number {
  return DateTime.toEpochMillis(
    DateTime.makeZonedUnsafe(`${day}T00:00:00`, { timeZone, adjustForTimeZone: true }),
  );
}

export function usageBudgetPeriodBounds(
  period: UsageBudgetPeriod,
  now: number,
  timeZone: string,
): { readonly startedAtMs: number; readonly resetsAtMs: number } {
  const zonedNow = DateTime.makeZonedUnsafe(now, { timeZone });
  if (period === "5h") {
    const dayStart = DateTime.startOf(zonedNow, "day");
    const dayStartMs = DateTime.toEpochMillis(dayStart);
    const startedAtMs = dayStartMs + Math.floor((now - dayStartMs) / FIVE_HOURS_MS) * FIVE_HOURS_MS;
    return { startedAtMs, resetsAtMs: startedAtMs + FIVE_HOURS_MS };
  }
  const start =
    period === "daily"
      ? DateTime.startOf(zonedNow, "day")
      : period === "weekly"
        ? DateTime.startOf(zonedNow, "week", { weekStartsOn: 1 })
        : DateTime.startOf(zonedNow, "month");
  const reset = DateTime.add(
    start,
    period === "daily" ? { days: 1 } : period === "weekly" ? { weeks: 1 } : { months: 1 },
  );
  return { startedAtMs: DateTime.toEpochMillis(start), resetsAtMs: DateTime.toEpochMillis(reset) };
}

function bucketStart(bucket: UsageBucket, timeZone: string): number {
  return bucket.hourStart === undefined
    ? zonedDay(bucket.day, timeZone)
    : Date.parse(bucket.hourStart);
}

function bucketEnd(bucket: UsageBucket, timeZone: string): number {
  return bucket.hourStart === undefined
    ? DateTime.toEpochMillis(
        DateTime.add(DateTime.makeZonedUnsafe(bucketStart(bucket, timeZone), { timeZone }), {
          days: 1,
        }),
      )
    : bucketStart(bucket, timeZone) + 60 * 60 * 1000;
}

/**
 * A 30-day daily read and a 24-hour hourly read overlap. Prefer the hourly cells
 * for days they cover so combined budget reads never count current usage twice.
 */
function selectableBuckets(
  summaries: readonly Pick<UsageSummary, "buckets" | "timeZone">[],
): readonly UsageBucket[] {
  const buckets = summaries.flatMap((summary) => summary.buckets);
  const hourlyDays = new Set(
    buckets.flatMap((bucket) =>
      bucket.hourStart === undefined ? [] : [`${bucket.provider}\0${bucket.model}\0${bucket.day}`],
    ),
  );
  return buckets.filter(
    (bucket) =>
      bucket.hourStart !== undefined ||
      !hourlyDays.has(`${bucket.provider}\0${bucket.model}\0${bucket.day}`),
  );
}

export function summarizeLocalUsage(
  summaries: readonly Pick<UsageSummary, "buckets" | "timeZone">[],
  input: {
    readonly provider: UsageProviderKind;
    readonly model?: string | undefined;
    readonly sinceMs?: number | undefined;
    readonly untilMs?: number | undefined;
  },
): LocalUsageTotals {
  const timeZone = summaries[0]?.timeZone ?? "UTC";
  const sinceMs = input.sinceMs ?? Number.NEGATIVE_INFINITY;
  const untilMs = input.untilMs ?? Number.POSITIVE_INFINITY;
  const totals = { ...EMPTY_TOTALS };
  const models = new Map<string, LocalModelUsage>();
  let costUsd = 0;
  for (const bucket of selectableBuckets(summaries)) {
    if (bucket.provider !== input.provider) continue;
    if (input.model !== undefined && bucket.model !== input.model) continue;
    const start = bucketStart(bucket, timeZone);
    const end = bucketEnd(bucket, timeZone);
    if (!Number.isFinite(start) || start >= untilMs || end <= sinceMs) continue;
    totals.uncachedInputTokens += bucket.totals.uncachedInputTokens;
    totals.cachedInputTokens += bucket.totals.cachedInputTokens;
    totals.cacheCreationTokens += bucket.totals.cacheCreationTokens;
    totals.outputTokens += bucket.totals.outputTokens;
    totals.reasoningTokens += bucket.totals.reasoningTokens;
    costUsd += bucket.costUsd;
    const model = models.get(bucket.model);
    const totalTokens =
      bucket.totals.uncachedInputTokens +
      bucket.totals.cachedInputTokens +
      bucket.totals.cacheCreationTokens +
      bucket.totals.outputTokens;
    models.set(bucket.model, {
      model: bucket.model,
      totalTokens: (model?.totalTokens ?? 0) + totalTokens,
      costUsd: (model?.costUsd ?? 0) + bucket.costUsd,
    });
  }
  return {
    ...totals,
    totalTokens:
      totals.uncachedInputTokens +
      totals.cachedInputTokens +
      totals.cacheCreationTokens +
      totals.outputTokens,
    costUsd,
    models: [...models.values()].sort(
      (left, right) =>
        right.totalTokens - left.totalTokens || left.model.localeCompare(right.model),
    ),
  };
}

export function resolveUsageBudget(
  budget: UsageBudget,
  summaries: readonly Pick<UsageSummary, "buckets" | "timeZone">[],
  target: { readonly driver: string; readonly model?: string | undefined },
  now: number,
): UsageBudgetProgress {
  const timeZone = summaries[0]?.timeZone ?? "UTC";
  const { startedAtMs, resetsAtMs } = usageBudgetPeriodBounds(budget.period, now, timeZone);
  const provider = usageProviderKindForDriver(target.driver);
  const usage =
    provider === null
      ? null
      : summarizeLocalUsage(summaries, {
          provider,
          model: target.model,
          sinceMs: startedAtMs,
          untilMs: resetsAtMs,
        });
  const used = budget.metric === "tokens" ? (usage?.totalTokens ?? 0) : (usage?.costUsd ?? 0);
  const usedPercent = (used / budget.limit) * 100;
  const remainingPercent = Math.round(100 - Math.max(0, Math.min(100, usedPercent)));
  const elapsed = Math.max(
    0,
    Math.min(1, (now - startedAtMs) / Math.max(1, resetsAtMs - startedAtMs)),
  );
  const paceGap = usedPercent - elapsed * 100;
  return {
    used,
    limit: budget.limit,
    remaining: Math.max(0, budget.limit - used),
    usedPercent,
    remainingPercent,
    pace: paceGap > 5 ? "ahead" : paceGap < -5 ? "under" : "on",
    paceRemainingPercent: Math.round((1 - elapsed) * 100),
    tone: remainingPercent <= 10 ? "error" : remainingPercent <= 20 ? "warning" : "normal",
    startedAt: DateTime.formatIso(DateTime.makeUnsafe(startedAtMs)),
    resetsAt: DateTime.formatIso(DateTime.makeUnsafe(resetsAtMs)),
  };
}
