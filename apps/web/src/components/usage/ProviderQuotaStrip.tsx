import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId, ServerProvider, ServerProviderUsageWindow } from "@ocean/contracts";
import {
  resolveUsageBudget,
  summarizeLocalUsage,
  usageBudgetTargetId,
  usageProviderKindForDriver,
} from "@ocean/shared/usageBudgets";
import { formatTokens, formatUsd, makeWindow } from "@ocean/shared/usageFormat";
import { useState } from "react";
import { localUsagePhase, useUsage } from "../../state/usage";
import { serverEnvironment } from "../../state/server";
import {
  type LimitPace,
  paceOf,
  paceRemainingPercent,
  remainingPercent,
} from "@ocean/shared/usageLimits";
import { formatResetsIn } from "@ocean/shared/usageLimitsCopy";
import { Link } from "@tanstack/react-router";
import { msg, T, useGT, useMessages } from "gt-react";
import { GaugeIcon, ShieldCheckIcon, ZapIcon } from "lucide-react";

import { m } from "~/i18n/messages";

import { useNowMinute } from "../../hooks/useNowMinute";
import { cn } from "../../lib/utils";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { PaceIcon, barColor } from "./UsageLimits";

export type QuotaTone = "normal" | "warning" | "error";

export interface SummarizedQuotaWindow {
  readonly id: string;
  readonly label: string;
  readonly shortLabel: string;
  readonly remainingPercent: number;
  readonly usedPercent: number;
  readonly pace: LimitPace | null;
  readonly paceRemainingPercent: number | null;
  readonly resetsAt: string | undefined;
  readonly windowDurationMins: number | undefined;
  readonly tone: QuotaTone;
}

export interface ProviderQuotaSummary {
  readonly windows: ReadonlyArray<SummarizedQuotaWindow>;
  readonly lowestRemainingPercent: number | null;
  readonly lowestTone: QuotaTone;
  readonly isSubscription: boolean;
}

const API_AUTH_TYPES: ReadonlySet<string> = new Set([
  "apikey",
  "api-key",
  "gemini-api-key",
  "agent-platform",
  "bedrock",
  "vertex",
  "customendpoint",
]);

export function isSubscriptionProviderSnapshot(
  provider: Pick<ServerProvider, "driver" | "auth">,
): boolean {
  if (provider.driver === "opencode") return false;
  if (provider.auth.endpoint !== undefined && provider.auth.endpoint.trim().length > 0) {
    return false;
  }
  const authType = provider.auth.type?.trim().toLowerCase();
  if (authType !== undefined && API_AUTH_TYPES.has(authType)) {
    return false;
  }
  return true;
}

export function shortQuotaWindowLabel(
  window: Pick<ServerProviderUsageWindow, "id" | "kind" | "label" | "windowDurationMins">,
): string {
  if (window.kind === "session") {
    if (window.windowDurationMins === 300 || /5\s*h|5-hour/i.test(window.label)) return "5h";
    return m(msg("Sess"));
  }
  if (window.kind === "weekly") return "7d";
  if (window.kind === "monthly") return m(msg("Mo"));
  if (/5\s*h/i.test(window.label)) return "5h";
  if (/week|7\s*d/i.test(window.label)) return "7d";
  return window.label.slice(0, 6);
}

export function quotaTone(remaining: number): QuotaTone {
  if (remaining <= 10) return "error";
  if (remaining <= 20) return "warning";
  return "normal";
}

export function summarizeProviderQuota(
  provider: ServerProvider,
  now: number,
): ProviderQuotaSummary {
  const rawWindows = provider.usageLimits?.windows ?? [];
  const windows: SummarizedQuotaWindow[] = rawWindows.map((window) => {
    const remaining = remainingPercent(window);
    return {
      id: window.id,
      label: window.label,
      shortLabel: shortQuotaWindowLabel(window),
      remainingPercent: remaining,
      usedPercent: window.usedPercent,
      pace: paceOf(window, now),
      paceRemainingPercent: paceRemainingPercent(window, now),
      resetsAt: window.resetsAt,
      windowDurationMins: window.windowDurationMins,
      tone: quotaTone(remaining),
    };
  });
  const lowestRemainingPercent =
    windows.length > 0 ? windows.reduce((min, w) => Math.min(min, w.remainingPercent), 100) : null;
  return {
    windows,
    lowestRemainingPercent,
    lowestTone: lowestRemainingPercent === null ? "normal" : quotaTone(lowestRemainingPercent),
    isSubscription: isSubscriptionProviderSnapshot(provider),
  };
}

function toneTextClass(tone: QuotaTone): string {
  switch (tone) {
    case "error":
      return "text-error-foreground";
    case "warning":
      return "text-warning-foreground";
    case "normal":
      return "text-foreground";
  }
}

function toneBarClass(tone: QuotaTone): string | null {
  switch (tone) {
    case "error":
      return "bg-error";
    case "warning":
      return "bg-warning";
    case "normal":
      return null;
  }
}

export function ProviderQuotaStrip(props: {
  readonly provider: ServerProvider;
  readonly variant: "picker" | "settings";
  readonly environmentId?: EnvironmentId | null | undefined;
  readonly model?: string | undefined;
  readonly onOpenUsage?: (() => void) | undefined;
  readonly className?: string | undefined;
}) {
  return (
    <>
      <NativeQuotaStrip {...props} />
      {props.environmentId != null && (props.provider.usageLimits?.windows.length ?? 0) > 0 ? (
        <AdditionalLocalQuota {...props} environmentId={props.environmentId} />
      ) : null}
    </>
  );
}

function AdditionalLocalQuota(props: {
  readonly provider: ServerProvider;
  readonly variant: "picker" | "settings";
  readonly environmentId: EnvironmentId;
  readonly model?: string | undefined;
  readonly onOpenUsage?: (() => void) | undefined;
  readonly className?: string | undefined;
}) {
  const settings = useAtomValue(serverEnvironment.settingsValueAtom(props.environmentId));
  const nowMinute = useNowMinute();
  const modelBudget = props.model
    ? settings?.usageBudgets?.[usageBudgetTargetId(props.provider.driver, props.model)]
    : undefined;
  const providerBudget = settings?.usageBudgets?.[usageBudgetTargetId(props.provider.driver)];
  return modelBudget?.enabled || providerBudget?.enabled ? (
    <LocalQuotaStrip {...props} now={Date.parse(`${nowMinute}:00Z`)} />
  ) : null;
}

function NativeQuotaStrip({
  provider,
  variant,
  environmentId,
  model,
  onOpenUsage,
  className,
}: {
  readonly provider: ServerProvider;
  readonly variant: "picker" | "settings";
  readonly environmentId?: EnvironmentId | null | undefined;
  readonly model?: string | undefined;
  readonly onOpenUsage?: (() => void) | undefined;
  readonly className?: string | undefined;
}) {
  const gt = useGT();
  const m = useMessages();
  const nowMinute = useNowMinute();
  const now = Date.parse(`${nowMinute}:00Z`);
  const summary = summarizeProviderQuota(provider, now);
  const accentColor = barColor(provider.driver);
  const displayName = provider.displayName?.trim() || String(provider.driver);

  if (summary.windows.length === 0 && environmentId != null) {
    return (
      <LocalQuotaStrip
        provider={provider}
        environmentId={environmentId}
        model={model}
        variant={variant}
        onOpenUsage={onOpenUsage}
        className={className}
        now={now}
      />
    );
  }

  if (variant === "picker") {
    if (summary.windows.length === 0) {
      const authLabel =
        provider.auth.label?.trim() ||
        (summary.isSubscription ? gt("Subscription") : gt("API / Local"));
      const modelCount = provider.models.filter((model) => !model.isLegacy).length;
      return (
        <Link
          to="/usage"
          onClick={() => onOpenUsage?.()}
          className={cn(
            "flex items-center justify-between gap-2 border-t border-border/70 bg-background/70 px-2.5 py-1.5 text-2xs text-muted-foreground transition-colors hover:bg-muted/60 hover:text-foreground",
            className,
          )}
        >
          <span className="flex min-w-0 items-center gap-1.5 truncate">
            <span
              aria-hidden
              className="size-1.5 shrink-0 rounded-full"
              style={{ backgroundColor: accentColor }}
            />
            <span className="truncate font-medium text-foreground/85">{displayName}</span>
            <span>·</span>
            <span className="truncate">{authLabel}</span>
            {modelCount > 0 ? (
              <>
                <span>·</span>
                <span className="tabular-nums">{gt("{count} models", { count: modelCount })}</span>
              </>
            ) : null}
          </span>
          <span className="shrink-0 font-medium text-foreground/80">{gt("Usage →")}</span>
        </Link>
      );
    }

    const soonestWindow = provider.usageLimits?.windows.find((w) => w.resetsAt);
    const soonestReset = soonestWindow ? formatResetsIn(soonestWindow, now, m) : null;

    return (
      <Link
        to="/usage"
        onClick={() => onOpenUsage?.()}
        className={cn(
          "flex items-center gap-2.5 border-t border-border/70 bg-background/70 px-2.5 py-1.5 text-2xs transition-colors hover:bg-muted/60",
          className,
        )}
      >
        <div className="flex min-w-0 flex-1 items-center gap-3 overflow-hidden">
          {summary.windows.slice(0, 2).map((w) => {
            const overrideBar = toneBarClass(w.tone);
            return (
              <span key={w.id} className="flex min-w-0 items-center gap-1.5">
                <span className="shrink-0 text-muted-foreground">{w.shortLabel}</span>
                <span className={cn("shrink-0 font-semibold tabular-nums", toneTextClass(w.tone))}>
                  {w.remainingPercent}%
                </span>
                <span className="relative h-1.5 w-10 shrink-0 overflow-hidden rounded-full bg-muted/90">
                  {w.remainingPercent > 0 ? (
                    <span
                      className={cn(
                        "block h-full w-full origin-left rounded-full transition-transform duration-300 ease-out will-change-transform",
                        overrideBar,
                      )}
                      style={{
                        transform: `scaleX(${Math.max(0, Math.min(1, w.remainingPercent / 100))})`,
                        ...(overrideBar ? {} : { backgroundColor: accentColor }),
                      }}
                    />
                  ) : null}
                </span>
              </span>
            );
          })}
        </div>
        {soonestReset ? (
          <span className="shrink-0 text-muted-foreground tabular-nums">↻ {soonestReset}</span>
        ) : (
          <span className="shrink-0 font-medium text-muted-foreground">{gt("Limits →")}</span>
        )}
      </Link>
    );
  }

  // variant === "settings"
  return (
    <div
      className={cn(
        "mt-2 flex flex-col gap-2.5 rounded-xl border border-border/60 bg-background/60 p-3 text-xs",
        className,
      )}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 font-medium text-foreground">
          <GaugeIcon className="size-3.5 text-muted-foreground" aria-hidden />
          <span>
            <T>Quota & Subagent Pacing</T>
          </span>
        </div>
        <div className="flex items-center gap-1.5">
          <Badge variant={summary.isSubscription ? "secondary" : "outline"} size="sm">
            {summary.isSubscription ? (
              <span className="inline-flex items-center gap-1">
                <ShieldCheckIcon className="size-3" aria-hidden />
                {gt("Subscription · Paced")}
              </span>
            ) : (
              <span className="inline-flex items-center gap-1">
                <ZapIcon className="size-3" aria-hidden />
                {gt("API / Local · Fast")}
              </span>
            )}
          </Badge>
          <Button render={<Link to="/usage" />} size="xs" variant="ghost">
            <T>Open Usage</T>
          </Button>
        </div>
      </div>
      {summary.windows.length > 0 ? (
        <div className="grid gap-2 sm:grid-cols-2">
          {summary.windows.map((w, idx) => {
            const raw = provider.usageLimits?.windows[idx];
            const resetsIn = raw ? formatResetsIn(raw, now, m) : null;
            const overrideBar = toneBarClass(w.tone);
            return (
              <div key={w.id} className="flex flex-col gap-1 rounded-lg bg-muted/35 px-2.5 py-2">
                <div className="flex items-baseline justify-between gap-2">
                  <span className="truncate text-muted-foreground">{w.label}</span>
                  <span className={cn("font-semibold tabular-nums", toneTextClass(w.tone))}>
                    {gt("{remaining}% left", { remaining: w.remainingPercent })}
                  </span>
                </div>
                <div className="relative h-1.5 overflow-hidden rounded-full bg-muted">
                  {w.remainingPercent > 0 ? (
                    <div
                      className={cn(
                        "h-full w-full origin-left rounded-full transition-transform duration-300 ease-out will-change-transform",
                        overrideBar,
                      )}
                      style={{
                        transform: `scaleX(${Math.max(0, Math.min(1, w.remainingPercent / 100))})`,
                        ...(overrideBar ? {} : { backgroundColor: accentColor }),
                      }}
                    />
                  ) : null}
                </div>
                <div className="flex items-center justify-between gap-2 text-2xs text-muted-foreground tabular-nums">
                  <span>{resetsIn ?? gt("Active window")}</span>
                  {w.pace ? <PaceIcon pace={w.pace} /> : null}
                </div>
              </div>
            );
          })}
        </div>
      ) : (
        <p className="text-muted-foreground">
          {provider.usageLimits?.unavailable?.message ??
            gt(
              "No remote quota windows reported for this account. Token and cost history is tracked in Usage.",
            )}
        </p>
      )}
    </div>
  );
}

function LocalQuotaStrip({
  provider,
  environmentId,
  model,
  variant,
  onOpenUsage,
  className,
  now,
}: {
  readonly provider: ServerProvider;
  readonly environmentId: EnvironmentId;
  readonly model?: string | undefined;
  readonly variant: "picker" | "settings";
  readonly onOpenUsage?: (() => void) | undefined;
  readonly className?: string | undefined;
  readonly now: number;
}) {
  const gt = useGT();
  const settings = useAtomValue(serverEnvironment.settingsValueAtom(environmentId));
  const [windows] = useState(() => ({
    daily: makeWindow(32),
    hourly: makeWindow(1, undefined, "hour"),
  }));
  const daily = useUsage(windows.daily);
  const hourly = useUsage(windows.hourly);
  const summaries = daily.environments.flatMap((entry) =>
    entry.environmentId === environmentId && entry.summary ? [entry.summary] : [],
  );
  const hours = hourly.environments.flatMap((entry) =>
    entry.environmentId === environmentId && entry.summary ? [entry.summary] : [],
  );
  const kind = usageProviderKindForDriver(provider.driver);
  const usage = kind === null ? null : summarizeLocalUsage(hours, { provider: kind });
  const phase = localUsagePhase(
    [...daily.environments, ...hourly.environments].filter(
      (entry) => entry.environmentId === environmentId,
    ),
    (usage?.totalTokens ?? 0) > 0 || (usage?.costUsd ?? 0) > 0,
  );
  const modelBudget = model
    ? settings?.usageBudgets?.[usageBudgetTargetId(provider.driver, model)]
    : undefined;
  const budget = modelBudget?.enabled
    ? modelBudget
    : settings?.usageBudgets?.[usageBudgetTargetId(provider.driver)];
  const progress =
    budget?.enabled && (budget.period === "5h" ? hours : summaries).length > 0
      ? resolveUsageBudget(
          budget,
          budget.period === "5h" ? hours : summaries,
          { driver: provider.driver, model: budget === modelBudget ? model : undefined },
          now,
        )
      : null;
  const amount = (value: number) =>
    budget?.metric === "costUsd" ? formatUsd(value) : formatTokens(value);
  return (
    <Link
      to="/usage"
      onClick={onOpenUsage}
      className={cn(
        variant === "picker"
          ? "flex items-center justify-between gap-2 border-t px-2.5 py-1.5 text-2xs"
          : "mt-2 flex flex-col gap-2 rounded-xl border p-3 text-xs",
        className,
      )}
    >
      <span>
        {progress
          ? gt("{remaining}% left · {used} used of {limit}", {
              remaining: progress.remainingPercent,
              used: amount(progress.used),
              limit: amount(progress.limit),
            })
          : phase === "loading"
            ? gt("Scanning local history…")
            : phase === "empty"
              ? gt("No local usage yet")
              : gt("24h: {tokens} tokens · {cost}", {
                  tokens: formatTokens(usage?.totalTokens ?? 0),
                  cost: formatUsd(usage?.costUsd ?? 0),
                })}
      </span>
      {phase === "loading" && !progress ? (
        <span
          aria-hidden
          className="h-1.5 w-16 shrink-0 rounded-full bg-muted-foreground/15 motion-safe:animate-skeleton"
        />
      ) : null}
      {progress ? (
        <span className="h-1.5 w-16 overflow-hidden rounded-full bg-muted">
          <span
            className="block h-full bg-primary"
            style={{ width: `${progress.remainingPercent}%` }}
          />
        </span>
      ) : null}
      <span>{gt("Usage →")}</span>
    </Link>
  );
}
