import { useAtomValue } from "@effect/atom-react";
import {
  AuthProvidersManageScope,
  AuthSettingsWriteScope,
  type EnvironmentId,
  type ServerProvider,
  type UsageBudget,
  type UsageBudgetPeriod,
} from "@ocean/contracts";
import {
  resolveUsageBudget,
  summarizeLocalUsage,
  usageBudgetTargetId,
  usageProviderKindForDriver,
  type UsageBudgetProgress,
} from "@ocean/shared/usageBudgets";
import { formatDuration } from "@ocean/shared/usageLimitsCopy";
import { formatTokens, formatUsd, makeWindow } from "@ocean/shared/usageFormat";
import { T, useGT, useLocale, useMessages } from "gt-react";
import { PlusIcon } from "lucide-react";
import { useState } from "react";

import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import type { EnvironmentUsageStatus } from "../../state/usage";
import { localUsagePhase, useUsage } from "../../state/usage";
import { cn } from "../../lib/utils";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { providerClients } from "../settings/providerDriverMeta";
import { AddUsageLimitSourceDialog } from "../settings/AddUsageLimitSourceDialog";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Skeleton } from "../ui/skeleton";
import { PaceIcon, barColor } from "./UsageLimits";
import { UsageBudgetDialog } from "./UsageBudgetDialog";
import { isSubscriptionProviderSnapshot } from "./ProviderQuotaStrip";

interface BudgetTarget {
  readonly model?: string | undefined;
  readonly label: string;
}

function periodLabel(period: UsageBudgetPeriod, gt: ReturnType<typeof useGT>): string {
  switch (period) {
    case "5h":
      return gt("5-hour quota");
    case "daily":
      return gt("Daily quota");
    case "weekly":
      return gt("Weekly quota");
    case "monthly":
      return gt("Monthly quota");
  }
}

function LocalBudgetMeter({
  budget,
  progress,
  now,
  color,
}: {
  readonly budget: UsageBudget;
  readonly progress: UsageBudgetProgress;
  readonly now: number;
  readonly color: string;
}) {
  const gt = useGT();
  const m = useMessages();
  const locale = useLocale();
  const amount = (value: number) =>
    budget.metric === "tokens" ? formatTokens(value) : formatUsd(value, locale);
  const resetsIn = formatDuration(Math.max(0, Date.parse(progress.resetsAt) - now), m);
  const tone =
    progress.tone === "error"
      ? "text-error-foreground"
      : progress.tone === "warning"
        ? "text-warning-foreground"
        : "text-foreground";
  const barTone =
    progress.tone === "error" ? "bg-error" : progress.tone === "warning" ? "bg-warning" : null;
  return (
    <div className="grid gap-1.5 rounded-xl bg-muted/35 px-3 py-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
        <span className="font-medium text-muted-foreground">
          {budget.label ?? periodLabel(budget.period, gt)}
        </span>
        <span className={cn("flex items-center gap-2 font-semibold tabular-nums", tone)}>
          {gt("{remaining}% left", { remaining: progress.remainingPercent })}
          <PaceIcon pace={progress.pace} />
        </span>
      </div>
      <div className="h-2 overflow-hidden rounded-full bg-muted">
        {progress.remainingPercent > 0 ? (
          <div
            className={cn("h-full w-full origin-left rounded-full", barTone)}
            style={{
              transform: `scaleX(${Math.max(0, Math.min(1, progress.remainingPercent / 100))})`,
              ...(barTone === null ? { backgroundColor: color } : {}),
            }}
          />
        ) : null}
      </div>
      <div className="flex flex-wrap justify-between gap-2 text-2xs text-muted-foreground tabular-nums">
        <span>
          {gt("{used} used of {limit}", {
            used: amount(progress.used),
            limit: amount(progress.limit),
          })}
        </span>
        <span>{gt("Resets in {duration}", { duration: resetsIn })}</span>
      </div>
    </div>
  );
}

function UsageSummaryCell({
  label,
  tokens,
  cost,
}: {
  readonly label: string;
  readonly tokens: number;
  readonly cost: number;
}) {
  const locale = useLocale();
  return (
    <div className="rounded-lg bg-muted/30 px-2.5 py-2">
      <div className="text-2xs text-muted-foreground">{label}</div>
      <div className="text-sm font-semibold text-foreground tabular-nums">
        {formatTokens(tokens)}
      </div>
      <div className="text-2xs text-muted-foreground tabular-nums">{formatUsd(cost, locale)}</div>
    </div>
  );
}

function TokenShare({ usage }: { readonly usage: ReturnType<typeof summarizeLocalUsage> }) {
  const gt = useGT();
  if (usage.totalTokens === 0) return null;
  const segments = [
    { label: gt("Input"), value: usage.uncachedInputTokens, color: "var(--foreground)" },
    {
      label: gt("Cache"),
      value: usage.cachedInputTokens + usage.cacheCreationTokens,
      color: "var(--muted-foreground)",
    },
    {
      label: gt("Output", { $context: "output tokens" }),
      value: usage.outputTokens,
      color: "var(--primary)",
    },
  ].filter((segment) => segment.value > 0);
  return (
    <div className="grid gap-1.5">
      <div className="flex h-1.5 overflow-hidden rounded-full bg-muted">
        {segments.map((segment) => (
          <div
            key={segment.label}
            style={{
              width: `${(segment.value / usage.totalTokens) * 100}%`,
              backgroundColor: segment.color,
            }}
          />
        ))}
      </div>
      <div className="flex flex-wrap gap-x-3 text-2xs text-muted-foreground">
        {segments.map((segment) => (
          <span key={segment.label}>
            {segment.label} {formatTokens(segment.value)}
          </span>
        ))}
      </div>
    </div>
  );
}

function LocalProviderCard({
  environmentId,
  environmentLabel,
  provider,
  dailyUsage,
  hourlyUsage,
  now,
}: {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly provider: ServerProvider;
  readonly dailyUsage: readonly EnvironmentUsageStatus[];
  readonly hourlyUsage: readonly EnvironmentUsageStatus[];
  readonly now: number;
}) {
  const gt = useGT();
  const settings = useAtomValue(serverEnvironment.settingsValueAtom(environmentId));
  const canWrite = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const canManageSources = useEnvironmentScope(environmentId, AuthProvidersManageScope);
  const [target, setTarget] = useState<BudgetTarget | null>(null);
  const [addingSource, setAddingSource] = useState(false);
  const kind = usageProviderKindForDriver(provider.driver);
  const dailySummaries = dailyUsage.flatMap((entry) =>
    entry.environmentId === environmentId && entry.summary !== null ? [entry.summary] : [],
  );
  const hourlySummaries = hourlyUsage.flatMap((entry) =>
    entry.environmentId === environmentId && entry.summary !== null ? [entry.summary] : [],
  );
  const empty = {
    totalTokens: 0,
    costUsd: 0,
    models: [],
    uncachedInputTokens: 0,
    cachedInputTokens: 0,
    cacheCreationTokens: 0,
    outputTokens: 0,
    reasoningTokens: 0,
  };
  const day =
    kind === null
      ? empty
      : summarizeLocalUsage(hourlySummaries, {
          provider: kind,
          sinceMs: now - 24 * 60 * 60 * 1000,
          untilMs: now,
        });
  const week =
    kind === null
      ? empty
      : summarizeLocalUsage(dailySummaries, {
          provider: kind,
          sinceMs: now - 7 * 24 * 60 * 60 * 1000,
          untilMs: now,
        });
  const month =
    kind === null
      ? empty
      : summarizeLocalUsage(dailySummaries, {
          provider: kind,
          sinceMs: now - 30 * 24 * 60 * 60 * 1000,
          untilMs: now,
        });
  const label =
    provider.displayName?.trim() ||
    providerClients.get(provider.driver)?.label ||
    String(provider.driver);
  const color = barColor(provider.driver);
  const budgets = settings?.usageBudgets ?? {};
  const providerBudget = budgets[usageBudgetTargetId(provider.driver)];
  const supportsBudgets = settings !== null;
  const maxModelTokens = Math.max(1, ...month.models.map((model) => model.totalTokens));
  const phase = localUsagePhase(
    [...dailyUsage, ...hourlyUsage].filter((entry) => entry.environmentId === environmentId),
    month.totalTokens > 0 || month.costUsd > 0,
  );
  const authLabel =
    provider.driver === "acpRegistry"
      ? gt("Local / ACP")
      : isSubscriptionProviderSnapshot(provider)
        ? gt("Subscription")
        : gt("API key");

  return (
    <section className="flex flex-col gap-4 rounded-2xl border border-border/60 bg-card/50 p-5 shadow-xs">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-2">
          <ProviderInstanceIcon
            driverKind={provider.driver}
            displayName={label}
            className="size-6 shrink-0"
            iconClassName="size-5"
          />
          <div className="min-w-0">
            <h2 className="truncate text-sm font-medium text-foreground">{label}</h2>
            <div className="text-2xs text-muted-foreground">{environmentLabel}</div>
          </div>
          <Badge variant="secondary" size="sm">
            {authLabel}
          </Badge>
        </div>
        <div className="flex items-center gap-1.5">
          {canManageSources ? (
            <Button size="xs" variant="ghost" onClick={() => setAddingSource(true)}>
              <PlusIcon className="size-3" aria-hidden />
              <T>HTTP source</T>
            </Button>
          ) : null}
          {canWrite && supportsBudgets ? (
            <Button size="xs" variant="outline" onClick={() => setTarget({ label })}>
              {providerBudget ? gt("Edit quota") : gt("Set quota")}
            </Button>
          ) : null}
        </div>
      </div>

      {providerBudget?.enabled &&
      kind !== null &&
      dailySummaries.length > 0 &&
      hourlySummaries.length > 0 ? (
        <LocalBudgetMeter
          budget={providerBudget}
          progress={resolveUsageBudget(
            providerBudget,
            providerBudget.period === "5h" ? hourlySummaries : dailySummaries,
            { driver: provider.driver },
            now,
          )}
          now={now}
          color={color}
        />
      ) : null}

      {phase === "loading" ? (
        <div className="grid gap-2" aria-live="polite">
          <p className="text-xs text-muted-foreground">
            <T>Scanning local history…</T>
          </p>
          <div className="grid grid-cols-3 gap-2">
            <Skeleton className="h-14" />
            <Skeleton className="h-14" />
            <Skeleton className="h-14" />
          </div>
        </div>
      ) : phase === "empty" ? (
        <p className="text-xs text-muted-foreground">
          <T>No local usage yet</T>
        </p>
      ) : (
        <>
          <div className="grid grid-cols-3 gap-2">
            <UsageSummaryCell label={gt("24 hours")} tokens={day.totalTokens} cost={day.costUsd} />
            <UsageSummaryCell label={gt("7 days")} tokens={week.totalTokens} cost={week.costUsd} />
            <UsageSummaryCell
              label={gt("30 days")}
              tokens={month.totalTokens}
              cost={month.costUsd}
            />
          </div>
          <TokenShare usage={month} />
        </>
      )}

      {month.models.length > 0 ? (
        <div className="grid gap-2 border-t border-border/50 pt-3">
          <h3 className="text-xs font-medium text-muted-foreground">
            <T>Models · 30 days</T>
          </h3>
          {month.models.map((model) => {
            const modelBudget = budgets[usageBudgetTargetId(provider.driver, model.model)];
            return (
              <div key={model.model} className="grid gap-1.5 rounded-lg bg-muted/20 px-2.5 py-2">
                <div className="flex items-center gap-3 text-xs">
                  <span className="min-w-0 flex-1 truncate font-medium text-foreground">
                    {model.model}
                  </span>
                  <span className="shrink-0 text-muted-foreground tabular-nums">
                    {formatTokens(model.totalTokens)} · {formatUsd(model.costUsd)}
                  </span>
                  {canWrite && supportsBudgets ? (
                    <Button
                      size="xs"
                      variant="ghost"
                      aria-label={
                        modelBudget
                          ? gt("Edit quota for {model}", { model: model.model })
                          : gt("Set quota for {model}", { model: model.model })
                      }
                      onClick={() => setTarget({ model: model.model, label: model.model })}
                    >
                      {modelBudget ? gt("Edit quota") : gt("Set quota")}
                    </Button>
                  ) : null}
                </div>
                <div className="h-1 overflow-hidden rounded-full bg-muted">
                  <div
                    className="h-full rounded-full"
                    style={{
                      width: `${(model.totalTokens / maxModelTokens) * 100}%`,
                      backgroundColor: color,
                    }}
                  />
                </div>
                {modelBudget?.enabled ? (
                  <LocalBudgetMeter
                    budget={modelBudget}
                    progress={resolveUsageBudget(
                      modelBudget,
                      modelBudget.period === "5h" ? hourlySummaries : dailySummaries,
                      { driver: provider.driver, model: model.model },
                      now,
                    )}
                    now={now}
                    color={color}
                  />
                ) : null}
              </div>
            );
          })}
        </div>
      ) : null}

      {target ? (
        <UsageBudgetDialog
          key={usageBudgetTargetId(provider.driver, target.model)}
          environmentId={environmentId}
          driver={provider.driver}
          model={target.model}
          targetLabel={target.label}
          budget={budgets[usageBudgetTargetId(provider.driver, target.model)]}
          onOpenChange={(open) => {
            if (!open) setTarget(null);
          }}
        />
      ) : null}
      {addingSource ? (
        <AddUsageLimitSourceDialog
          open
          kind="http"
          environmentId={environmentId}
          environmentLabel={environmentLabel}
          sources={settings?.usageLimitSources ?? {}}
          onOpenChange={(open) => {
            if (!open) setAddingSource(false);
          }}
        />
      ) : null}
    </section>
  );
}

export function LocalUsageMeterCards({
  presentations,
  dailyUsage,
  hourlyUsage,
  now,
}: {
  readonly presentations: ReadonlyMap<
    EnvironmentId,
    {
      readonly entry: { readonly target: { readonly label: string } };
      readonly serverConfig: { readonly providers: readonly ServerProvider[] } | null;
    }
  >;
  readonly dailyUsage: readonly EnvironmentUsageStatus[];
  readonly hourlyUsage: readonly EnvironmentUsageStatus[];
  readonly now: number;
}) {
  return [...presentations].flatMap(([environmentId, presentation]) =>
    (presentation.serverConfig?.providers ?? [])
      .filter((provider) => provider.enabled && provider.installed)
      .map((provider) => (
        <LocalProviderCard
          key={`${environmentId}:${provider.instanceId}`}
          environmentId={environmentId}
          environmentLabel={presentation.entry.target.label}
          provider={provider}
          dailyUsage={dailyUsage}
          hourlyUsage={hourlyUsage}
          now={now}
        />
      )),
  );
}

export function LocalUsageSection({
  presentations,
  now,
}: {
  readonly presentations: Parameters<typeof LocalUsageMeterCards>[0]["presentations"];
  readonly now: number;
}) {
  const [windows] = useState(() => ({
    daily: makeWindow(32),
    hourly: makeWindow(1, undefined, "hour"),
  }));
  const daily = useUsage(windows.daily);
  const hourly = useUsage(windows.hourly);
  return (
    <div className="grid gap-4">
      <LocalUsageMeterCards
        presentations={presentations}
        dailyUsage={daily.environments}
        hourlyUsage={hourly.environments}
        now={now}
      />
    </div>
  );
}
