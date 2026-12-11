import type {
  EnvironmentId,
  ProviderDriverKind,
  ProviderInstanceId,
  ServerProvider,
} from "@ocean/contracts";
import { USAGE_CONTRACT_VERSION } from "@ocean/contracts";
import type { MergedUsage } from "@ocean/shared/usageMerge";
import { describe, expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/index.css";

import { render } from "../../../test/render";

const ENV_ID = vi.hoisted(() => "desk" as EnvironmentId);
const CHECKED_AT = vi.hoisted(() => "2026-12-03T10:00:00.000Z");

const MOCK_PROVIDER = vi.hoisted(
  (): ServerProvider =>
    ({
      instanceId: "codex" as ProviderInstanceId,
      driver: "codex" as ProviderDriverKind,
      displayName: "Codex",
      enabled: true,
      installed: true,
      version: "0.164.0",
      status: "ready",
      auth: { status: "authenticated", type: "chatgpt", label: "ChatGPT Team" },
      checkedAt: CHECKED_AT,
      models: [],
      slashCommands: [],
      skills: [],
      usageLimits: {
        checkedAt: CHECKED_AT,
        windows: [
          {
            id: "primary",
            kind: "session",
            label: "5-hour limit",
            usedPercent: 18,
            windowDurationMins: 300,
            resetsAt: "2026-12-03T12:30:00.000Z",
          },
        ],
      },
    }) as ServerProvider,
);

const MOCK_MERGED_USAGE = vi.hoisted((): MergedUsage => ({
  costUsd: 12.5,
  totalTokens: 1_500_000,
  cachedInputTokens: 600_000,
  uncachedInputTokens: 700_000,
  cacheCreationTokens: 0,
  outputTokens: 200_000,
  reasoningTokens: 0,
  records: 4,
  sessions: 4,
  costQuality: {
    providerReportedShare: 0,
    modelPricedShare: 1,
    unpricedShare: 0,
    cacheSavingsUsd: 1.25,
  },
  categoryCost: {
    input: 7.5,
    cacheRead: 1.0,
    cacheWrite: 0,
    output: 4.0,
    unsplit: 0,
  },
  speedCost: {
    standard: 12.5,
    fast: 0,
    ultrafast: 0,
    premium: 0,
  },
  providers: [
    {
      provider: "codex",
      costUsd: 12.5,
      totalTokens: 1_500_000,
      costShare: 1,
      tokenShare: 1,
      sessions: 4,
      records: 4,
    },
  ],
  models: [
    {
      model: "gpt-5.3-codex",
      provider: "codex",
      costUsd: 12.5,
      totalTokens: 1_500_000,
      tokens: {
        uncachedInputTokens: 700_000,
        cachedInputTokens: 600_000,
        cacheCreationTokens: 0,
        outputTokens: 200_000,
        reasoningTokens: 0,
      },
      records: 4,
      unpricedRecords: 0,
      unpricedTokens: 0,
      costShare: 1,
      tokenShare: 1,
    },
  ],
  daily: [],
  hourly: [],
  threads: [
    {
      threadId: "thread-1" as MergedUsage["threads"][number]["threadId"],
      environmentId: ENV_ID,
      costUsd: 12.5,
      totalTokens: 1_500_000,
      records: 4,
    },
  ],
  duplicateSources: [],
  contributingEnvironments: [ENV_ID],
  contractMismatches: [],
}));

vi.mock(import("~/state/presentation"), async (original) => {
  const { Atom } = await import("effect/reactivity");
  const actual = await original();
  const presentation = {
    entry: { target: { label: "Desk" } },
    connection: { phase: "connected" },
    serverConfig: {
      providers: [MOCK_PROVIDER],
      environment: { capabilities: {} },
    },
  };
  const map = new Map([[ENV_ID, presentation]]);
  return {
    ...actual,
    environmentPresentations: {
      ...actual.environmentPresentations,
      presentationsAtom: Atom.make(map) as never,
      presentationsWithProvidersAtom: Atom.make(map) as never,
    },
  };
});

vi.mock(import("~/state/server"), async (original) => {
  const { Atom } = await import("effect/reactivity");
  const { mergeWithDefaultKeybindings } = await import("@ocean/shared/keybindings");
  const actual = await original();
  return {
    ...actual,
    primaryServerKeybindingsAtom: Atom.make(mergeWithDefaultKeybindings([])) as never,
  };
});

vi.mock(import("~/state/usage"), async (original) => {
  const actual = await original();
  const environments = [
    {
      environmentId: ENV_ID,
      label: "Desk",
      isPending: false,
      canReadDiagnostics: true,
      isConnected: true,
      error: null,
      summary: {
        contractVersion: USAGE_CONTRACT_VERSION,
        sources: [],
        timeZone: "UTC",
        buckets: [
          {
            day: "2026-12-03",
            provider: "codex",
            model: "gpt-5.3-codex",
            totals: {
              uncachedInputTokens: 100,
              cachedInputTokens: 20,
              cacheCreationTokens: 0,
              outputTokens: 30,
              reasoningTokens: 0,
            },
            costUsd: 0.25,
          },
        ],
      },
    },
  ];
  return {
    ...actual,
    useUsage: (() => ({
      merged: MOCK_MERGED_USAGE,
      environments,
      selectedEnvironments: environments,
      isPending: false,
      shown: {
        window: {
          sinceDay: "2026-11-04",
          untilDay: "2026-12-03",
          timeZone: "UTC",
          resolution: "day",
        },
        merged: MOCK_MERGED_USAGE,
      },
      isPartial: false,
      refresh: async () => {},
    })) as never,
  };
});

vi.mock(import("~/hooks/useSettings"), async (original) => {
  const { DEFAULT_UNIFIED_SETTINGS } = await import("@ocean/contracts/settings");
  const actual = await original();
  return {
    ...actual,
    usePrimarySettings: ((selector?: (s: typeof DEFAULT_UNIFIED_SETTINGS) => unknown) =>
      selector ? selector(DEFAULT_UNIFIED_SETTINGS) : DEFAULT_UNIFIED_SETTINGS) as never,
  };
});

vi.mock(import("~/state/session"), async (original) => ({
  ...(await original()),
  useEnvironmentScope: () => false,
  readEnvironmentScope: () => false,
}));

vi.mock(import("~/state/use-atom-command"), async (original) => ({
  ...(await original()),
  useAtomCommand: (() => vi.fn(async () => ({ _tag: "Success", value: {} }))) as never,
}));

vi.mock(import("@ocean/client-runtime/state/usage"), async (original) => ({
  ...(await original()),
  refreshUsageLimits: async () => {},
}));

import { UsagePage } from "./UsagePage";

describe("UsagePage", () => {
  it("shows summary and per-model breakdown on Spend and Tokens without live quotas, and keeps quotas in Plans", async () => {
    await page.viewport(1280, 900);
    localStorage.removeItem("ocean:usage-page-preferences:v1");
    using _cleanup = {
      [Symbol.dispose]: () => localStorage.removeItem("ocean:usage-page-preferences:v1"),
    };

    await using _screen = await render(<UsagePage />, { router: "/usage" });

    // Default Plans view shows the quota/headroom data.
    const dialog = page.getByRole("dialog");
    await expect.element(dialog.getByText("5-hour limit")).toBeVisible();
    await expect.element(dialog.getByText("82%").first()).toBeVisible();
    await expect.element(dialog.getByText("Models · 30 days")).toBeVisible();
    await expect.element(dialog.getByText("gpt-5.3-codex")).toBeVisible();

    // Switch to Spend view: summary + model breakdown, no Live quotas & headroom block.
    await dialog.getByRole("button", { name: "Spend" }).click();
    await expect.element(dialog.getByText("Estimated cost").first()).toBeVisible();
    await expect.element(dialog.getByText("gpt-5.3-codex")).toBeVisible();
    await expect.element(dialog.getByText("$12.50").first()).toBeVisible();
    await expect.element(dialog.getByText("By chat")).toBeVisible();
    await expect.element(dialog.getByRole("link", { name: "thread-1" })).toBeVisible();
    await expect.element(dialog.getByText("Live quotas & headroom")).not.toBeInTheDocument();
    await expect.element(dialog.getByText("View pooled limits →")).not.toBeInTheDocument();

    // Switch to Tokens view: Processed tokens summary + model breakdown, no Live quotas & headroom block.
    await dialog.getByRole("button", { name: "Tokens" }).click();
    await expect.element(dialog.getByText("Processed tokens").first()).toBeVisible();
    await expect.element(dialog.getByText("1.50M").first()).toBeVisible();
    await expect.element(dialog.getByText("gpt-5.3-codex")).toBeVisible();
    await expect.element(dialog.getByText("Live quotas & headroom")).not.toBeInTheDocument();
  });
});
