import { describe, expect, it } from "vite-plus/test";
import { resolveWorkEntryOrbState, type OceanOrbState } from "./OceanAgentOrb";
import type { TimelineWorkEntry } from "./timelineRowContext";

function makeEntry(overrides: Partial<TimelineWorkEntry>): TimelineWorkEntry {
  return {
    id: "entry-1",
    createdAt: "2026-12-02T00:00:00.000Z",
    label: "Working",
    tone: "tool",
    ...overrides,
  } as TimelineWorkEntry;
}

const PERMITTED_STATES = new Set<OceanOrbState>([
  "working",
  "searching",
  "solving",
  "listening",
  "connecting",
  "weaving",
  "composing",
  "breathing",
]);

describe("OceanAgentOrb", () => {
  it("maps work entries to permitted thinking-orb states and never uses shaping", () => {
    const samples: ReadonlyArray<[Partial<TimelineWorkEntry>, OceanOrbState]> = [
      [{ tone: "thinking", itemType: "reasoning", label: "Thinking" }, "breathing"],
      [{ label: "Grep files", detail: "search" }, "searching"],
      [{ label: "Run bash command", detail: "vitest" }, "solving"],
      [{ label: "Create plan", detail: "subagent" }, "weaving"],
      [{ label: "Connect MCP server", detail: "oauth" }, "connecting"],
      [{ label: "Listen voice", detail: "audio" }, "listening"],
      [{ label: "Compose response", detail: "draft" }, "composing"],
      [{ label: "Generic step", detail: "other" }, "working"],
    ];

    for (const [overrides, expected] of samples) {
      const state = resolveWorkEntryOrbState(makeEntry(overrides));
      expect(state).toBe(expected);
      expect(PERMITTED_STATES.has(state)).toBe(true);
      expect(state as string).not.toBe("shaping");
    }
  });
});
