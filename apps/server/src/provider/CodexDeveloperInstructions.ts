import type { AgentFeedbackMode, SubagentLimits } from "@ocean/contracts";
import type { V2TurnStartParams__AdditionalContextEntry } from "effect-codex-app-server/schema";
import { buildRuntimeInstructions } from "@ocean/provider-core/server/runtimeInstructions";

import {
  OCEAN_BROWSER_TOOL_INSTRUCTIONS,
  OCEAN_DEVICE_TOOL_INSTRUCTIONS,
  oceanOrchestrationSections,
} from "@ocean/provider-core/server/orchestrationInstructions";

/** Codex silently truncates additionalContext values over 1,000 tokens, counted as UTF-8 bytes / 4. */
export const CODEX_ADDITIONAL_CONTEXT_VALUE_MAX_BYTES = 4_000;

export interface OceanToolAvailability {
  readonly browser: boolean;
  readonly device: boolean;
}

const normalizeAvailability = (
  availability: boolean | OceanToolAvailability,
): OceanToolAvailability =>
  typeof availability === "boolean" ? { browser: availability, device: false } : availability;

/** Instructions for unavailable tools would steer the model away from its remaining automation. */
const toolInstructions = (availability: boolean | OceanToolAvailability): string => {
  const tools = normalizeAvailability(availability);
  return [
    tools.browser ? OCEAN_BROWSER_TOOL_INSTRUCTIONS : "",
    tools.device ? OCEAN_DEVICE_TOOL_INSTRUCTIONS : "",
  ]
    .filter(Boolean)
    .join("\n\n");
};

export interface CodexRuntimeInfo {
  readonly agentFeedback?: AgentFeedbackMode;
  readonly model: string;
  readonly modelName?: string | undefined;
  readonly reasoningEffort?: string | undefined;
}

/** Keep this outside collaboration mode; model-catalog mode text overrides client developer_instructions. */
export function buildCodexAdditionalContext(
  runtime: CodexRuntimeInfo,
  toolsAvailable: boolean | OceanToolAvailability = true,
  subagentLimits?: SubagentLimits,
  contextLevel?: "lean" | "guided",
): Record<string, V2TurnStartParams__AdditionalContextEntry> {
  if (contextLevel === "lean") {
    return {
      t3_code_runtime: {
        kind: "application",
        value: buildRuntimeInstructions({ harness: "Codex", ...runtime, contextLevel }),
      },
    };
  }
  const tools = toolInstructions(toolsAvailable);
  // Split values to fit per-entry caps; number keys because Codex emits them in key order.
  return {
    ...Object.fromEntries(
      oceanOrchestrationSections(subagentLimits).map((section, index) => [
        `t3_code_orchestration_${String(index + 1).padStart(2, "0")}`,
        { kind: "application" as const, value: section },
      ]),
    ),
    t3_code_runtime: {
      kind: "application",
      value: buildRuntimeInstructions({ harness: "Codex", ...runtime }),
    },
    ...(tools ? { t3_code_tools: { kind: "application", value: tools } } : {}),
  };
}
