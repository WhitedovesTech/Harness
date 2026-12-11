import { assert, describe, it } from "@effect/vitest";

import {
  OCEAN_DEVICE_TOOL_INSTRUCTIONS,
  OCEAN_DEVICE_TOOL_INSTRUCTIONS_WITH_TOOL_SEARCH,
  OCEAN_ORCHESTRATION_INSTRUCTIONS,
  oceanAcpPromptWithInstructions,
  oceanOrchestrationInstructions,
  oceanOrchestrationPrompt,
  oceanOrchestrationSystemPrompt,
} from "./orchestrationInstructions.ts";

describe("Ocean device instructions", () => {
  it("route device work through device_open and give Claude the line that loads the tools", () => {
    for (const intent of ["`device_list`", "`device_open`", "`agent-device`", "ssh", "`hostId`"]) {
      assert.include(OCEAN_DEVICE_TOOL_INSTRUCTIONS, intent);
    }
    assert.notInclude(OCEAN_DEVICE_TOOL_INSTRUCTIONS, "ToolSearch");
    const loadLine =
      " Load them with ToolSearch `select:mcp__ocean__device_list,mcp__ocean__device_open,mcp__ocean__device_screenshot,mcp__ocean__device_close`.";
    assert.include(OCEAN_DEVICE_TOOL_INSTRUCTIONS_WITH_TOOL_SEARCH, loadLine);
    assert.equal(
      OCEAN_DEVICE_TOOL_INSTRUCTIONS_WITH_TOOL_SEARCH.replace(loadLine, ""),
      OCEAN_DEVICE_TOOL_INSTRUCTIONS,
    );
  });

  it("open the app before the returned command's snapshots, screenshots and input", () => {
    assert.include(
      OCEAN_DEVICE_TOOL_INSTRUCTIONS,
      "its snapshots, screenshots and input need `open <app>` first,",
    );
  });

  it("keep the failure rule from taking over or closing a session another thread holds", () => {
    // agent-device's DEVICE_IN_USE advice is to rerun with the owner's --session or close it first.
    assert.include(
      OCEAN_DEVICE_TOOL_INSTRUCTIONS,
      "follow its advice once, but never reuse or close another session unless the user explicitly asked; if it still fails,",
    );
  });

  it("reach OpenCode and Cursor only when the session holds device access", () => {
    assert.include(oceanOrchestrationSystemPrompt(true, true), OCEAN_DEVICE_TOOL_INSTRUCTIONS);
    assert.notInclude(oceanOrchestrationSystemPrompt(true, false), "## Ocean devices");
    assert.isUndefined(oceanOrchestrationSystemPrompt(false, true));

    const firstRun = (hasDeviceTools: boolean) =>
      oceanOrchestrationPrompt({
        prompt: "Check the login screen.",
        hasOceanMcp: true,
        hasDeviceTools,
        orchestrationDelivered: false,
        deviceInstructionsDelivered: false,
      });
    assert.include(firstRun(true), OCEAN_DEVICE_TOOL_INSTRUCTIONS);
    assert.notInclude(firstRun(false), "## Ocean devices");

    const laterRun = (deviceInstructionsDelivered: boolean) =>
      oceanOrchestrationPrompt({
        prompt: "Check the login screen.",
        hasOceanMcp: true,
        hasDeviceTools: true,
        orchestrationDelivered: true,
        deviceInstructionsDelivered,
      });
    assert.include(laterRun(false), OCEAN_DEVICE_TOOL_INSTRUCTIONS);
    assert.notInclude(laterRun(false), OCEAN_ORCHESTRATION_INSTRUCTIONS.trim());
    assert.equal(laterRun(true), "Check the login screen.");

    // A provider's own guidance reaches a conversation that already had the rest.
    const providerRun = (providerInstructionsDelivered: boolean) =>
      oceanOrchestrationPrompt({
        prompt: "Check the login screen.",
        hasOceanMcp: true,
        hasDeviceTools: false,
        orchestrationDelivered: true,
        deviceInstructionsDelivered: false,
        providerInstructions: "Mark awaited shells.",
        providerInstructionsDelivered,
      });
    assert.include(providerRun(false), "Mark awaited shells.");
    assert.notInclude(providerRun(false), OCEAN_ORCHESTRATION_INSTRUCTIONS.trim());
    assert.equal(providerRun(true), "Check the login screen.");
  });

  it("reach ACP agents again when device access changes mid-thread", () => {
    const state = { interactionMode: "default", hasOceanMcp: true, hasDeviceTools: false } as const;
    const withDevices = oceanAcpPromptWithInstructions({
      prompt: "Check the login screen.",
      state: { ...state, hasDeviceTools: true },
      previousState: state,
    });
    assert.include(withDevices, OCEAN_DEVICE_TOOL_INSTRUCTIONS);
    assert.equal(
      oceanAcpPromptWithInstructions({ prompt: "Again.", state, previousState: state }),
      "Again.",
    );
    assert.notInclude(oceanAcpPromptWithInstructions({ prompt: "Hi.", state }), "## Ocean devices");
  });
});

describe("Ocean orchestration limits", () => {
  const customLimits = { maxRunning: 7, maxPerSubscriptionAccount: 4 } as const;

  it("state the live running caps and keep the default text for the defaults", () => {
    assert.include(
      oceanOrchestrationInstructions(customLimits),
      "concurrent subagents at 7 (4 per subscription account)",
    );
    assert.include(
      OCEAN_ORCHESTRATION_INSTRUCTIONS,
      "concurrent subagents at 3 (2 per subscription account)",
    );
    assert.equal(oceanOrchestrationInstructions(), OCEAN_ORCHESTRATION_INSTRUCTIONS);
  });

  it("thread the live caps through every prompt shape", () => {
    const expected = "concurrent subagents at 7 (4 per subscription account)";
    assert.include(oceanOrchestrationSystemPrompt(true, false, customLimits) ?? "", expected);
    assert.include(
      oceanOrchestrationPrompt({
        prompt: "Do the work.",
        hasOceanMcp: true,
        hasDeviceTools: false,
        orchestrationDelivered: false,
        deviceInstructionsDelivered: false,
        subagentLimits: customLimits,
      }),
      expected,
    );

    const state = {
      interactionMode: "default",
      hasOceanMcp: true,
      hasDeviceTools: false,
      subagentLimits: customLimits,
    } as const;
    const { subagentLimits: _limits, ...stateBeforeLimits } = state;
    assert.include(oceanAcpPromptWithInstructions({ prompt: "Do the work.", state }), expected);
    assert.include(
      oceanAcpPromptWithInstructions({
        prompt: "Do the work.",
        state,
        previousState: stateBeforeLimits,
      }),
      expected,
      "a changed cap reaches an ACP conversation that already had the instructions",
    );
  });
});

describe("Ocean context levels", () => {
  const guided = {
    prompt: "fix it",
    hasOceanMcp: true,
    hasDeviceTools: true,
    deviceInstructionsDelivered: false,
    providerInstructions: "Provider tools.",
  } as const;

  it("send Ocean's prose once per session in Guided, and none in Lean", () => {
    const first = oceanOrchestrationPrompt({ ...guided, orchestrationDelivered: false });
    assert.include(first, "## Ocean orchestration");
    assert.include(first, "## Ocean devices");
    assert.include(first, "Provider tools.");

    const later = oceanOrchestrationPrompt({
      ...guided,
      orchestrationDelivered: true,
      deviceInstructionsDelivered: true,
      providerInstructionsDelivered: true,
    });
    assert.equal(later, "fix it");

    assert.equal(
      oceanOrchestrationPrompt({
        ...guided,
        orchestrationDelivered: false,
        contextLevel: "lean",
      }),
      "fix it",
    );
    assert.isUndefined(oceanOrchestrationSystemPrompt(true, true, undefined, "lean"));
    assert.include(
      oceanOrchestrationSystemPrompt(true, true, undefined, "guided") ?? "",
      "## Ocean orchestration",
    );
  });

  it("send ACP agents the Guided index once, and again only when the level changes", () => {
    const state = {
      interactionMode: "default",
      hasOceanMcp: true,
      hasDeviceTools: false,
      contextLevel: "guided",
    } as const;
    const first = oceanAcpPromptWithInstructions({ prompt: "go", state });
    assert.include(first, "## Ocean orchestration");
    assert.equal(
      oceanAcpPromptWithInstructions({ prompt: "go", state, previousState: state }),
      "go",
    );

    const lean = oceanAcpPromptWithInstructions({
      prompt: "go",
      state: { ...state, contextLevel: "lean" },
      previousState: state,
    });
    assert.notInclude(lean, "## Ocean orchestration");
    assert.notInclude(lean, "## Ocean browser");
    assert.include(lean, "## Ocean interaction mode: Default");
    assert.include(lean, "ACP fallback");
  });
});
