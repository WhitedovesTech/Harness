import type { ContextWindowSnapshot } from "@ocean/client-runtime/state/context-window";
import { expect, it } from "vite-plus/test";

import { render } from "../../../test/render";
import { ThreadDetailsContext } from "./ThreadDetailsUsage";

function snapshot(overrides: Partial<ContextWindowSnapshot> = {}): ContextWindowSnapshot {
  return {
    usedTokens: 84_000,
    totalProcessedTokens: null,
    maxTokens: 200_000,
    remainingTokens: 116_000,
    usedPercentage: 42,
    remainingPercentage: 58,
    compactedFromTokens: null,
    inputTokens: null,
    cachedInputTokens: null,
    outputTokens: null,
    reasoningOutputTokens: null,
    lastUsedTokens: null,
    lastInputTokens: null,
    lastCachedInputTokens: null,
    lastOutputTokens: null,
    lastReasoningOutputTokens: null,
    toolUses: null,
    durationMs: null,
    compactsAutomatically: true,
    autoCompactThreshold: null,
    cost: null,
    updatedAt: "2026-06-20T00:00:00.000Z",
    ...overrides,
  };
}

it("shows tokens used out of the window", async () => {
  await using screen = await render(<ThreadDetailsContext usage={snapshot()} />);
  await expect.element(screen.getByText("84k / 200k")).toBeVisible();
  await expect.element(screen.getByLabelText("Context: 42% used")).toBeVisible();
});

it("says so while a compaction is running, then what it compacted from", async () => {
  {
    await using screen = await render(<ThreadDetailsContext usage={snapshot()} compacting />);
    await expect.element(screen.getByText("Compacting…")).toBeVisible();
  }
  await using screen = await render(
    <ThreadDetailsContext
      usage={snapshot({ usedTokens: 12_000, usedPercentage: 6, compactedFromTokens: 150_000 })}
    />,
  );
  await expect.element(screen.getByText("12k / 200k")).toBeVisible();
});
