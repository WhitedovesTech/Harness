import { describe, expect, it } from "vite-plus/test";

import type { EnvironmentId, ServerProvider } from "@ocean/contracts";

import { liveQuotaCards, rankProvidersByMetric } from "./usageProviders";

const envA = "env-a" as EnvironmentId;
const envB = "env-b" as EnvironmentId;

function codex(input: {
  readonly email?: string;
  readonly instanceId?: string;
  readonly windows?: number;
  readonly authenticated?: boolean;
}): ServerProvider {
  return {
    instanceId: input.instanceId ?? "codex",
    driver: "codex",
    enabled: true,
    installed: true,
    auth: {
      status: input.authenticated === false ? "unauthenticated" : "authenticated",
      ...(input.email === undefined ? {} : { email: input.email }),
    },
    ...(input.windows === undefined
      ? {}
      : {
          usageLimits: {
            windows: Array.from({ length: input.windows }, (_, index) => ({ id: `w${index}` })),
          },
        }),
  } as unknown as ServerProvider;
}

describe("rankProvidersByMetric", () => {
  it("ranks by the selected metric, highest first", () => {
    const totals = [
      { provider: "codex" as const, totalTokens: 100, costUsd: 20 },
      { provider: "claude" as const, totalTokens: 200, costUsd: 10 },
    ];
    const providers = ["codex", "claude"] as const;

    expect(rankProvidersByMetric(providers, totals, "tokens")).toEqual(["claude", "codex"]);
    expect(rankProvidersByMetric(providers, totals, "cost")).toEqual(["codex", "claude"]);
  });

  it("keeps ties in input order without reordering the shared provider list", () => {
    const totals = [
      { provider: "codex" as const, totalTokens: 10, costUsd: 1 },
      { provider: "claude" as const, totalTokens: 10, costUsd: 1 },
      { provider: "grok" as const, totalTokens: 20, costUsd: 2 },
    ];
    const providers = ["claude", "codex", "grok"] as const;

    expect(rankProvidersByMetric(providers, totals, "tokens")).toEqual(["grok", "claude", "codex"]);
    expect(providers).toEqual(["claude", "codex", "grok"]);
  });
});

describe("liveQuotaCards", () => {
  it("keeps default instances from different environments and accounts apart", () => {
    const cards = liveQuotaCards(
      [
        { environmentId: envA, providers: [codex({ email: "a@example.com", windows: 2 })] },
        { environmentId: envB, providers: [codex({ email: "b@example.com", windows: 2 })] },
      ],
      new Set(),
    );

    expect(cards).toHaveLength(2);
    expect(new Set(cards.map((card) => card.key)).size).toBe(2);
  });

  it("falls back to environment + instance when no account is verified", () => {
    const cards = liveQuotaCards(
      [
        { environmentId: envA, providers: [codex({})] },
        {
          environmentId: envB,
          providers: [codex({ email: "x@example.com", authenticated: false })],
        },
      ],
      new Set(),
    );

    expect(cards.map((card) => card.key)).toEqual([`${envA}:codex:codex`, `${envB}:codex:codex`]);
  });

  it("shows one card for the same account on several environments, keeping the richest quota", () => {
    const cards = liveQuotaCards(
      [
        { environmentId: envA, providers: [codex({ email: "Same@example.com" })] },
        { environmentId: envB, providers: [codex({ email: "same@example.com", windows: 2 })] },
      ],
      new Set(),
    );

    expect(cards).toHaveLength(1);
    expect(cards[0]?.provider.usageLimits?.windows).toHaveLength(2);
  });

  it("attaches driver totals to exactly one quota-less card per driver", () => {
    const cards = liveQuotaCards(
      [
        { environmentId: envA, providers: [codex({ email: "a@example.com" })] },
        { environmentId: envB, providers: [codex({ email: "b@example.com", windows: 1 })] },
        { environmentId: envB, providers: [codex({ email: "c@example.com" })] },
      ],
      new Set(),
    );

    expect(cards.filter((card) => card.showsDriverTotals)).toHaveLength(1);
    expect(cards[0]?.showsDriverTotals).toBe(false);
    expect(cards[1]?.showsDriverTotals).toBe(true);
    expect(cards[2]?.showsDriverTotals).toBe(false);
  });

  it("skips hidden drivers", () => {
    expect(
      liveQuotaCards(
        [{ environmentId: envA, providers: [codex({})] }],
        new Set(["codex" as ServerProvider["driver"]]),
      ),
    ).toEqual([]);
  });
});
