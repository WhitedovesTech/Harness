import type { EnvironmentId, ServerProvider, UsageProviderKind } from "@ocean/contracts";

import { ProviderDriverKind } from "@ocean/contracts";

import type { UsageMetric } from "./usageShortcuts";

type UsageProviderPresentation = {
  readonly label: string;
  readonly color: string;
  readonly driverKind: ProviderDriverKind;
};

export const PROVIDER_PRESENTATION = {
  codex: {
    label: "Codex",
    color: "var(--contrast-foreground)",
    driverKind: ProviderDriverKind.make("codex"),
  },
  claude: {
    label: "Claude Code",
    color: "#d97757",
    driverKind: ProviderDriverKind.make("claudeAgent"),
  },
  grok: {
    label: "Grok Build",
    color: "color-mix(in oklab, var(--contrast-foreground) 72%, var(--background))",
    driverKind: ProviderDriverKind.make("grok"),
  },
  cursor: { label: "Cursor", color: "#8b8b8b", driverKind: ProviderDriverKind.make("cursor") },
  opencode: {
    label: "OpenCode",
    color: "#5b9bbd",
    driverKind: ProviderDriverKind.make("opencode"),
  },
  antigravity: {
    label: "Antigravity",
    color: "#8c7bd1",
    driverKind: ProviderDriverKind.make("antigravity"),
  },
  pi: {
    label: "Pi",
    color: "#4d9f8a",
    driverKind: ProviderDriverKind.make("pi"),
  },
  muse: {
    label: "Muse Code",
    color: "#0866ff",
    driverKind: ProviderDriverKind.make("muse"),
  },
} satisfies Record<UsageProviderKind, UsageProviderPresentation>;

export const PROVIDER_ORDER = Object.keys(PROVIDER_PRESENTATION) as UsageProviderKind[];

export function providersWithUsage(
  totals: readonly {
    readonly provider: UsageProviderKind;
    readonly costUsd: number;
    readonly totalTokens: number;
  }[],
): readonly UsageProviderKind[] {
  const active = new Set(
    totals
      .filter((entry) => entry.totalTokens > 0 || entry.costUsd > 0)
      .map((entry) => entry.provider),
  );
  return PROVIDER_ORDER.filter((provider) => active.has(provider));
}

export function rankProvidersByMetric(
  providers: readonly UsageProviderKind[],
  totals: readonly {
    readonly provider: UsageProviderKind;
    readonly costUsd: number;
    readonly totalTokens: number;
  }[],
  metric: UsageMetric,
): readonly UsageProviderKind[] {
  const field = metric === "cost" ? "costUsd" : "totalTokens";
  const value = (provider: UsageProviderKind) =>
    totals.find((entry) => entry.provider === provider)?.[field] ?? 0;
  return providers.toSorted((left, right) => value(right) - value(left));
}

export interface LiveQuotaCard {
  readonly key: string;
  readonly provider: ServerProvider;
  /** True on one quota-less card per driver; the card shows that driver's local usage totals instead. */
  readonly showsDriverTotals: boolean;
}

const quotaWindowCount = (provider: ServerProvider) => provider.usageLimits?.windows.length ?? 0;

/**
 * Default instance ids equal the driver name on every environment, so a card is keyed by the
 * authenticated account when known (one quota, shown once) and otherwise by environment + instance.
 */
export function liveQuotaCards(
  environments: Iterable<{
    readonly environmentId: EnvironmentId;
    readonly providers: readonly ServerProvider[];
  }>,
  hiddenDrivers: ReadonlySet<ProviderDriverKind>,
): readonly LiveQuotaCard[] {
  const byKey = new Map<string, ServerProvider>();
  for (const { environmentId, providers } of environments) {
    for (const provider of providers) {
      if (!provider.enabled || !provider.installed || hiddenDrivers.has(provider.driver)) continue;
      const identity =
        provider.auth.status === "authenticated"
          ? (provider.auth.email ?? provider.auth.profileId ?? provider.auth.workspaceId)
          : undefined;
      const key =
        identity === undefined
          ? `${environmentId}:${provider.driver}:${provider.instanceId}`
          : `${provider.driver}:account:${identity.trim().toLowerCase()}`;
      const existing = byKey.get(key);
      if (existing === undefined || quotaWindowCount(provider) > quotaWindowCount(existing)) {
        byKey.set(key, provider);
      }
    }
  }
  const seenDrivers = new Set<ProviderDriverKind>();
  return [...byKey]
    .toSorted(
      ([, a], [, b]) => (quotaWindowCount(a) > 0 ? 0 : 1) - (quotaWindowCount(b) > 0 ? 0 : 1),
    )
    .map(([key, provider]) => {
      const showsDriverTotals =
        quotaWindowCount(provider) === 0 && !seenDrivers.has(provider.driver);
      if (showsDriverTotals) seenDrivers.add(provider.driver);
      return { key, provider, showsDriverTotals };
    });
}
