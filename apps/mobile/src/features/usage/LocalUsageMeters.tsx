import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId, ServerProvider, UsageBudget, UsageSummary } from "@ocean/contracts";
import {
  resolveUsageBudget,
  summarizeLocalUsage,
  usageBudgetTargetId,
  usageProviderKindForDriver,
} from "@ocean/shared/usageBudgets";
import { formatTokens, formatUsd, makeWindow } from "@ocean/shared/usageFormat";
import { formatDuration } from "@ocean/shared/usageLimitsCopy";
import { providerClients } from "@ocean/client-runtime/provider-clients";
import { T, useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { View } from "react-native";
import { AppText as Text } from "../../components/ui/AppText";
import { ProviderIcon } from "../../components/ProviderIcon";
import { serverEnvironment } from "../../state/server";
import { useUsage } from "../../state/usage";
import { useProviderColors } from "./usageProviders";

function BudgetMeter({
  budget,
  driver,
  model,
  daily,
  hourly,
  now,
  color,
}: {
  readonly budget: UsageBudget;
  readonly driver: string;
  readonly model?: string | undefined;
  readonly daily: UsageSummary;
  readonly hourly: UsageSummary;
  readonly now: number;
  readonly color: string;
}) {
  const gt = useGT();
  const m = useMessages();
  const progress = resolveUsageBudget(
    budget,
    [budget.period === "5h" ? hourly : daily],
    { driver, model },
    now,
  );
  const amount = (value: number) =>
    budget.metric === "tokens" ? formatTokens(value) : formatUsd(value);
  const fillColor =
    progress.tone === "error" ? "#ef4444" : progress.tone === "warning" ? "#f59e0b" : color;
  const pace =
    progress.pace === "ahead"
      ? gt("Ahead of pace")
      : progress.pace === "under"
        ? gt("Under pace")
        : gt("On pace");
  return (
    <View className="gap-1.5 rounded-xl bg-subtle p-3">
      <View className="flex-row justify-between gap-2">
        <Text className="shrink text-sm font-app-medium text-foreground">
          {budget.label ?? gt("Local quota")}
        </Text>
        <Text className="text-sm font-app-medium text-foreground">
          {gt("{remaining}% left", { remaining: progress.remainingPercent })}
        </Text>
      </View>
      <View className="h-1.5 overflow-hidden rounded-full bg-subtle-strong">
        <View
          className="h-full rounded-full"
          style={{ width: `${progress.remainingPercent}%`, backgroundColor: fillColor }}
        />
      </View>
      <Text className="text-xs text-foreground-muted">
        {gt("{used} used of {limit} · {pace}", {
          used: amount(progress.used),
          limit: amount(progress.limit),
          pace,
        })}
      </Text>
      <Text className="text-xs text-foreground-muted">
        {gt("Resets in {duration}", {
          duration: formatDuration(Math.max(0, Date.parse(progress.resetsAt) - now), m),
        })}
      </Text>
    </View>
  );
}

function ProviderMeter({
  environmentId,
  environmentLabel,
  provider,
  daily,
  hourly,
  now,
}: {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly provider: ServerProvider;
  readonly daily: UsageSummary | null;
  readonly hourly: UsageSummary | null;
  readonly now: number;
}) {
  const gt = useGT();
  const settings = useAtomValue(serverEnvironment.settingsValueAtom(environmentId));
  const colors = useProviderColors();
  const kind = usageProviderKindForDriver(provider.driver);
  if (kind === null) return null;
  const label =
    provider.displayName?.trim() || providerClients.get(provider.driver)?.label || provider.driver;
  const budgets = settings?.usageBudgets ?? {};
  const budget = budgets[usageBudgetTargetId(provider.driver)];
  const day = hourly ? summarizeLocalUsage([hourly], { provider: kind }) : null;
  const month = daily
    ? summarizeLocalUsage([daily], { provider: kind, sinceMs: now - 30 * 86400000, untilMs: now })
    : null;
  const week = daily
    ? summarizeLocalUsage([daily], { provider: kind, sinceMs: now - 7 * 86400000, untilMs: now })
    : null;
  const modelPrefix = `${provider.driver}:`;
  const models = [...(month?.models ?? [])];
  for (const [target, modelBudget] of Object.entries(budgets)) {
    const model = target.startsWith(modelPrefix) ? target.slice(modelPrefix.length) : "";
    if (model && modelBudget.enabled && !models.some((entry) => entry.model === model)) {
      models.push({ model, totalTokens: 0, costUsd: 0 });
    }
  }
  const maxModelTokens = Math.max(1, ...models.map((model) => model.totalTokens));
  const color = colors[kind];
  return (
    <View className="gap-3 rounded-[24px] bg-grouped-card p-4">
      <View className="flex-row items-center gap-2">
        <ProviderIcon provider={provider.driver} size={20} />
        <View className="min-w-0 flex-1">
          <Text className="text-base font-app-medium text-foreground">{label}</Text>
          <Text className="text-xs text-foreground-muted">{environmentLabel}</Text>
        </View>
      </View>
      {daily && hourly && budget?.enabled ? (
        <BudgetMeter
          budget={budget}
          driver={provider.driver}
          daily={daily}
          hourly={hourly}
          now={now}
          color={color}
        />
      ) : null}
      {day && week && month ? (
        <>
          <Text className="text-sm text-foreground-muted">
            {gt("24h: {tokens} tokens · {cost}", {
              tokens: formatTokens(day.totalTokens),
              cost: formatUsd(day.costUsd),
            })}
          </Text>
          <Text className="text-sm text-foreground-muted">
            {gt("7d: {tokens} tokens · {cost}", {
              tokens: formatTokens(week.totalTokens),
              cost: formatUsd(week.costUsd),
            })}
          </Text>
          <Text className="text-sm text-foreground-muted">
            {gt("30d: {tokens} tokens · {cost}", {
              tokens: formatTokens(month.totalTokens),
              cost: formatUsd(month.costUsd),
            })}
          </Text>
          {models.map((model) => {
            const modelBudget = budgets[usageBudgetTargetId(provider.driver, model.model)];
            return (
              <View key={model.model} className="gap-1.5 border-t border-border-subtle pt-2">
                <Text className="text-sm font-app-medium text-foreground">{model.model}</Text>
                <Text className="text-xs text-foreground-muted">
                  {gt("{tokens} tokens · {cost}", {
                    tokens: formatTokens(model.totalTokens),
                    cost: formatUsd(model.costUsd),
                  })}
                </Text>
                <View className="h-1 overflow-hidden rounded-full bg-subtle-strong">
                  <View
                    className="h-full rounded-full"
                    style={{
                      width: `${(model.totalTokens / maxModelTokens) * 100}%`,
                      backgroundColor: color,
                    }}
                  />
                </View>
                {daily && hourly && modelBudget?.enabled ? (
                  <BudgetMeter
                    budget={modelBudget}
                    driver={provider.driver}
                    model={model.model}
                    daily={daily}
                    hourly={hourly}
                    now={now}
                    color={color}
                  />
                ) : null}
              </View>
            );
          })}
        </>
      ) : (
        <Text className="text-sm text-foreground-muted">
          <T>Local usage is unavailable or still loading.</T>
        </Text>
      )}
    </View>
  );
}

export function LocalUsageMeters({
  presentations,
  now,
}: {
  readonly presentations: ReadonlyMap<
    EnvironmentId,
    {
      readonly entry: { readonly target: { readonly label: string } };
      readonly serverConfig: { readonly providers: readonly ServerProvider[] } | null;
    }
  >;
  readonly now: number;
}) {
  const [windows] = useState(() => ({
    daily: makeWindow(32),
    hourly: makeWindow(1, undefined, "hour"),
  }));
  const daily = useUsage(windows.daily);
  const hourly = useUsage(windows.hourly);
  return (
    <View className="gap-3">
      {[...presentations].flatMap(([environmentId, presentation]) =>
        (presentation.serverConfig?.providers ?? [])
          .filter((provider) => provider.enabled && provider.installed)
          .map((provider) => (
            <ProviderMeter
              key={`${environmentId}:${provider.instanceId}`}
              environmentId={environmentId}
              environmentLabel={presentation.entry.target.label}
              provider={provider}
              daily={
                daily.environments.find((item) => item.environmentId === environmentId)?.summary ??
                null
              }
              hourly={
                hourly.environments.find((item) => item.environmentId === environmentId)?.summary ??
                null
              }
              now={now}
            />
          )),
      )}
    </View>
  );
}
