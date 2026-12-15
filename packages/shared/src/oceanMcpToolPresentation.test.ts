import { describe, expect, it } from "vite-plus/test";

import { LEGACY_MCP_SERVER_LABELS, LEGACY_MCP_TOOL_PREFIX } from "@ocean/contracts/legacyNames";

import {
  OCEAN_MCP_TOOL_NAMES,
  resolveOceanMcpSummaryAction,
  resolveOceanMcpToolDefinition,
  resolveOceanMcpToolPresentation,
} from "./oceanMcpToolPresentation.ts";

describe("resolveOceanMcpToolPresentation", () => {
  it("recognizes every Ocean tool across provider prefixes and completion suffixes", () => {
    for (const tool of OCEAN_MCP_TOOL_NAMES) {
      const presentation = resolveOceanMcpToolPresentation(tool);
      for (const prefix of [
        "mcp__ocean__",
        "Ocean.",
        "ocean.",
        "ocean-direct.",
        "mcp__ocean_direct__",
        "ocean/",
        "ocean:",
        "mcp_ocean_",
        "Ocean ",
        "ocean · ",
      ]) {
        expect(resolveOceanMcpToolPresentation(`${prefix}${tool} completed`), tool).toEqual(
          presentation,
        );
      }
      expect(resolveOceanMcpToolPresentation(`mcp__another-server__${tool}`), tool).toBeNull();
    }
  });

  it("displays tool items saved under legacy server labels and tool names", () => {
    const html = resolveOceanMcpToolPresentation("html_render");
    const read = resolveOceanMcpToolPresentation("ocean_thread_read");
    const delegate = resolveOceanMcpToolPresentation("delegate_task");
    expect(html).not.toBeNull();
    expect(read).not.toBeNull();
    expect(delegate).not.toBeNull();
    expect(resolveOceanMcpToolPresentation("mcp__ocean_code__html_render")).toEqual(html);
    for (const label of LEGACY_MCP_SERVER_LABELS) {
      expect(resolveOceanMcpToolPresentation(`mcp__${label}__html_render`), label).toEqual(html);
      expect(resolveOceanMcpToolPresentation(`${label}.html_render`), label).toEqual(html);
      expect(
        resolveOceanMcpToolPresentation(`mcp__${label}__${LEGACY_MCP_TOOL_PREFIX}thread_read`),
        label,
      ).toEqual(read);
      expect(resolveOceanMcpToolPresentation(`${label}-thread_abc_delegate_task`), label).toEqual(
        delegate,
      );
      expect(
        resolveOceanMcpToolPresentation(`${label}-thread_abc_${LEGACY_MCP_TOOL_PREFIX}thread_read`),
        label,
      ).toEqual(read);
    }
    expect(resolveOceanMcpToolPresentation(`${LEGACY_MCP_TOOL_PREFIX}thread_read`)).toEqual(read);
  });

  it("matches OpenCode 2's per-thread server names, whose thread ids hold underscores", () => {
    expect(
      resolveOceanMcpToolPresentation("ocean-thread_opencode2-adapter_delegate_task")?.displayName,
    ).toBe("Delegate a child task");
    expect(resolveOceanMcpToolPresentation("ocean-thread_opencode2-adapter_not_a_tool")).toBeNull();
  });
});

describe("resolveOceanMcpToolDefinition", () => {
  it("labels an action tool call as the action it ran", () => {
    expect(
      resolveOceanMcpToolDefinition("mcp__ocean__preview_act", { action: "type" })?.labels,
    ).toEqual(resolveOceanMcpToolDefinition("preview_type")?.labels);
    expect(
      resolveOceanMcpToolDefinition("ocean_thread_transfer", { action: "fork" })?.displayName,
    ).toBe(resolveOceanMcpToolDefinition("ocean_thread_fork")?.displayName);
    expect(resolveOceanMcpToolDefinition("preview_act", { action: "unknown" })?.labels[2]).toBe(
      "Used",
    );
  });
});

describe("resolveOceanMcpSummaryAction", () => {
  it("summarizes an action tool by the action each call ran", () => {
    expect(resolveOceanMcpSummaryAction("mcp__ocean__ocean_queue", { action: "list" })).toBe(
      "queue-list",
    );
    expect(resolveOceanMcpSummaryAction("ocean_queue", { action: "edit" })).toBe("queue-edit");
    expect(resolveOceanMcpSummaryAction("ocean_thread_transfer", { action: "status" })).toBe(
      "thread-transfers",
    );
    expect(resolveOceanMcpSummaryAction("ocean_thread_configure", {})).toBe("thread-configuration");
    expect(resolveOceanMcpSummaryAction("schedule_task", { scheduledTaskId: "task-1" })).toBe(
      "schedule-update",
    );
    expect(resolveOceanMcpSummaryAction("delegate_task", { task: "x" })).toBe("delegate");
  });
});
