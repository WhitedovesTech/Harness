import type { ServerProvider, ServerProviderUsageWindow } from "@ocean/contracts";
import {
  type LimitPace,
  paceOf,
  paceRemainingPercent,
  remainingPercent,
} from "@ocean/shared/usageLimits";
import { formatResetsIn } from "@ocean/shared/usageLimitsCopy";
import { formatTokens, formatUsd } from "@ocean/shared/usageFormat";
import { Link } from "@tanstack/react-router";
import { msg, T, useGT, useLocale, useMessages } from "gt-react";
import { GaugeIcon, ShieldCheckIcon, ZapIcon } from "lucide-react";

import { m } from "~/i18n/messages";

import { useNowMinute } from "../../hooks/useNowMinute";
import { cn } from "../../lib/utils";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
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

export function shortQuotaWindowLabel(window: Pick<ServerProviderUsageWindow, "id" | "kind" | "label" | "windowDurationMins">): string {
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
    windows.length > 0
      ? windows.reduce((min, w) => Math.min(min, w.remainingPercent), 100)
      : null;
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

export interface ProviderLocalUsageTotals {
  readonly totalTokens: number;
  readonly costUsd: number;
  readonly sessions: number;
}

export function ProviderQuotaStrip({
  provider,
  variant,
  usageTotals,
  onOpenUsage,
  className,
}: {
  readonly provider: ServerProvider;
  readonly variant: "overview-card" | "picker" | "settings";
  readonly usageTotals?: ProviderLocalUsageTotals | undefined;
  readonly onOpenUsage?: (() => void) | undefined;
  readonly className?: string | undefined;
}) {
  const gt = useGT();
  const locale = useLocale();
  const m = useMessages();
  const nowMinute = useNowMinute();
  const now = Date.parse(`${nowMinute}:00Z`);
  const summary = summarizeProviderQuota(provider, now);
  const accentColor = barColor(provider.driver);
  const displayName = provider.displayName?.trim() || String(provider.driver);

  if (variant === "picker") {
    if (summary.windows.length === 0) {
      const authLabel = provider.auth.label?.trim() || (summary.isSubscription ? gt("Subscription") : gt("API / Local"));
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
                <span className="tabular-nums">
                  {gt("{count} models", { count: modelCount })}
                </span>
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

  if (variant === "settings") {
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

  // variant === "overview-card"
  return (
    <div
      className={cn(
        "flex min-w-0 flex-col gap-3 rounded-2xl border border-border/60 bg-card/50 p-4 shadow-xs transition-colors hover:border-border/80",
        className,
      )}
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <ProviderInstanceIcon
            driverKind={provider.driver}
            displayName={displayName}
            accentColor={provider.accentColor}
            className="size-5 shrink-0"
            iconClassName="size-4"
          />
          <div className="min-w-0">
            <div className="truncate text-sm font-medium text-foreground">{displayName}</div>
            <div className="truncate text-2xs text-muted-foreground">
              {provider.auth.label?.trim() ||
                (summary.isSubscription ? gt("Subscription") : gt("API / Local"))}
            </div>
          </div>
        </div>
        {summary.lowestRemainingPercent !== null ? (
          <span
            className={cn(
              "shrink-0 rounded-full bg-muted/60 px-2 py-0.5 text-xs font-semibold tabular-nums",
              toneTextClass(summary.lowestTone),
            )}
          >
            {gt("{remaining}% min", { remaining: summary.lowestRemainingPercent })}
          </span>
        ) : (
          <Badge variant="outline" size="sm">
            {gt("Local history")}
          </Badge>
        )}
      </div>

      {summary.windows.length > 0 ? (
        <div className="flex flex-col gap-2">
          {summary.windows.map((w, idx) => {
            const raw = provider.usageLimits?.windows[idx];
            const resetsIn = raw ? formatResetsIn(raw, now, m) : null;
            const overrideBar = toneBarClass(w.tone);
            return (
              <div key={w.id} className="flex flex-col gap-1">
                <div className="flex items-baseline justify-between gap-2 text-xs">
                  <span className="truncate text-muted-foreground">{w.label}</span>
                  <span className="flex items-center gap-1.5 tabular-nums">
                    {w.pace ? <PaceIcon pace={w.pace} /> : null}
                    <span className={cn("font-semibold", toneTextClass(w.tone))}>
                      {gt("{remaining}% left", { remaining: w.remainingPercent })}
                    </span>
                  </span>
                </div>
                <div className="relative h-2 overflow-hidden rounded-full bg-muted/80">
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
                  {w.paceRemainingPercent !== null ? (
                    <span
                      aria-hidden
                      className="absolute inset-y-0 w-0.5 -translate-x-1/2 bg-foreground/80"
                      style={{
                        left: `clamp(2px, ${w.paceRemainingPercent}%, calc(100% - 2px))`,
                      }}
                    />
                  ) : null}
                </div>
                {resetsIn ? (
                  <span className="text-2xs text-muted-foreground tabular-nums">{resetsIn}</span>
                ) : null}
              </div>
            );
          })}
        </div>
      ) : (
        <div className="flex items-baseline justify-between gap-3 rounded-xl bg-muted/35 px-3 py-2.5 text-xs">
          <div className="flex flex-col gap-0.5">
            <span className="text-2xs text-muted-foreground">{gt("Tracked tokens")}</span>
            <span className="text-base font-semibold text-foreground tabular-nums">
              {usageTotals ? formatTokens(usageTotals.totalTokens) : "0"}
            </span>
          </div>
          <div className="flex flex-col items-end gap-0.5">
            <span className="text-2xs text-muted-foreground">
              {usageTotals
                ? gt("{count, plural, one {{count} session} other {{count} sessions}}", {
                    count: usageTotals.sessions,
                  })
                : gt("No sessions yet")}
            </span>
            <span className="font-medium text-muted-foreground tabular-nums">
              {usageTotals ? formatUsd(usageTotals.costUsd, locale) : formatUsd(0, locale)}
            </span>
          </div>
        </div>
      )}
    </div>
  );
}
