import { expect, it } from "@effect/vitest";
import {
  EnvironmentId,
  ProviderInstanceId,
  ThreadId,
  type AppState,
  type PanelControlAction,
} from "@ocean/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import * as ThreadManagement from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import * as McpToolAccessTestkit from "../../McpToolAccess.testkit.ts";
import * as PanelControl from "../../PanelControl.ts";
import * as UiHandlers from "./handlers.ts";
import { UiActionInput, UiToolkit } from "./tools.ts";

const callerId = ThreadId.make("ui-caller-thread");
const otherId = ThreadId.make("ui-other-thread");

const fixtureState: AppState = {
  screen: "thread",
  openThreadId: callerId,
  inspectorOpen: true,
  inspectorTab: "files",
  navigatorFilter: "all",
  theme: "dark",
  openDialogs: [],
};

const threadsLayer = Layer.mock(ThreadManagement.ThreadManagementService)({
  getThreadShell: (threadId) => Effect.succeed(McpToolAccessTestkit.liveThreadShell(threadId)),
  getProjectThreadRecords: ({ threadId }) =>
    Effect.succeed(
      McpToolAccessTestkit.idleThreadProjection(
        McpToolAccessTestkit.liveThreadShell(threadId),
      ) as never,
    ),
});

const setup = Effect.gen(function* () {
  const panel = yield* PanelControl.PanelControl;
  const scope: McpInvocationContext.McpInvocationScope = {
    environmentId: EnvironmentId.make("ui-environment"),
    requestNamespace: "ui-provider-session",
    thread: {
      threadId: callerId,
      providerSessionId: "ui-provider-session",
      providerInstanceId: ProviderInstanceId.make("codex"),
    },
    client: undefined,
    capabilities: new Set(["orchestration"]),
    issuedAt: 0,
  };
  const layerDependencies = Layer.mergeAll(
    Layer.succeed(PanelControl.PanelControl, panel),
    Layer.succeed(McpInvocationContext.McpInvocationContext, scope),
    threadsLayer,
  );
  const toolkit = yield* UiToolkit.pipe(
    Effect.provide(
      McpToolAccess.HandlersLayer.layer(UiHandlers.layer).pipe(Layer.provide(layerDependencies)),
    ),
  );
  const commands: Array<PanelControlAction> = [];
  yield* panel.subscribe("viewing-session", callerId).pipe(
    Stream.runForEach(({ requestId, command }) =>
      Effect.sync(() => {
        commands.push(command);
      }).pipe(
        Effect.andThen(
          panel.respond(
            "viewing-session",
            command.action === "app_state"
              ? { requestId, applied: true, state: fixtureState }
              : { requestId, applied: true },
          ),
        ),
      ),
    ),
    Effect.forkScoped({ startImmediately: true }),
  );
  const call = (
    tool: "ocean_ui" | "ocean_panel_control" | "ocean_app_state",
    input: typeof UiActionInput.Type | Record<string, never>,
  ) =>
    toolkit.handle(tool, input as never).pipe(
      Stream.unwrap,
      Stream.runCollect,
      Effect.map((chunks) => chunks.at(-1)?.result),
      Effect.provide(layerDependencies),
    );
  return { commands, call };
});

it.effect("ocean_app_state returns the viewing client's snapshot", () =>
  Effect.gen(function* () {
    const { call } = yield* setup;
    expect(yield* call("ocean_app_state", {})).toEqual(fixtureState);
    expect(yield* call("ocean_ui", { action: "app_state" })).toMatchObject({
      applied: true,
      action: "app_state",
      state: fixtureState,
    });
  }).pipe(Effect.provide(PanelControl.layer)),
);

it.effect("ocean_ui forwards every action to the client, forgivingly", () =>
  Effect.gen(function* () {
    const { commands, call } = yield* setup;
    const cases: Array<[typeof UiActionInput.Type, PanelControlAction]> = [
      [
        { action: "inspector_select_tab", value: "FILES" },
        { action: "inspector_select_tab", tab: "files" },
      ],
      [{ action: "inspector_open" }, { action: "inspector_open" }],
      [{ action: "inspector_close" }, { action: "inspector_close" }],
      [
        { action: "open_settings", value: "providers" },
        { action: "open_settings", section: "providers" },
      ],
      [{ action: "open_settings" }, { action: "open_settings" }],
      [
        { action: "open_usage", value: "limits" },
        { action: "open_usage", tab: "limits" },
      ],
      [
        { action: "set_navigator_filter", value: "Needs Attention" },
        { action: "set_navigator_filter", filter: "attention" },
      ],
      [{ action: "toggle_navigator" }, { action: "toggle_navigator" }],
      [{ action: "focus_composer" }, { action: "focus_composer" }],
      [
        { action: "set_theme", value: "AUTO" },
        { action: "set_theme", theme: "system" },
      ],
      [
        { action: "run_command", value: "usage.open" },
        { action: "run_command", command: "usage.open" },
      ],
      [
        { action: "show_toast", value: "Build finished", tone: "warn" },
        { action: "show_toast", message: "Build finished", tone: "warning" },
      ],
      [
        { action: "open_thread", threadId: otherId },
        { action: "open_thread", threadId: otherId },
      ],
    ];
    for (const [input] of cases) {
      expect(yield* call("ocean_ui", input)).toMatchObject({ applied: true });
    }
    // Legacy alias + legacy tab field + synonym still work.
    expect(
      yield* call("ocean_panel_control", { action: "select_tab", tab: "agents" }),
    ).toMatchObject({
      applied: true,
      action: "select_tab",
    });
    expect(commands).toEqual([
      ...cases.map(([, command]) => command),
      { action: "inspector_select_tab", tab: "workflow" },
    ]);
  }).pipe(Effect.provide(PanelControl.layer)),
);

it.effect("bad ocean_ui calls fail with a fix-up message and send nothing", () =>
  Effect.gen(function* () {
    const { commands, call } = yield* setup;
    const selectTab = yield* call("ocean_ui", { action: "inspector_select_tab" });
    expect(JSON.stringify(selectTab)).toContain("inspector_select_tab");
    expect(JSON.stringify(selectTab)).toContain("files");
    const theme = yield* call("ocean_ui", { action: "set_theme", value: "purple" });
    expect(JSON.stringify(theme)).toContain("light");
    const thread = yield* call("ocean_ui", { action: "open_thread" });
    expect(JSON.stringify(thread)).toContain("threadId");
    expect(commands).toEqual([]);
  }).pipe(Effect.provide(PanelControl.layer)),
);
