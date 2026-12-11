import * as Schema from "effect/Schema";
import { ThreadId } from "./baseSchemas.ts";

export const PanelControlTab = Schema.Literals([
  "browser",
  "changes",
  "terminal",
  "files",
  "workflow",
]);
export type PanelControlTab = typeof PanelControlTab.Type;

/** The sidebar's thread filter, mirrored so agents can read and change it. */
export const NavigatorFilter = Schema.Literals(["all", "running", "attention"]);
export type NavigatorFilter = typeof NavigatorFilter.Type;

/** Appearance modes an agent can select without editing a published theme. */
export const UiTheme = Schema.Literals(["light", "dark", "system"]);
export type UiTheme = typeof UiTheme.Type;

export const ToastTone = Schema.Literals(["info", "success", "warning", "error"]);
export type ToastTone = typeof ToastTone.Type;

/** A compact snapshot of what the person is looking at right now. */
export const AppState = Schema.Struct({
  screen: Schema.String,
  openThreadId: Schema.NullOr(ThreadId),
  inspectorOpen: Schema.Boolean,
  inspectorTab: Schema.NullOr(PanelControlTab),
  navigatorFilter: NavigatorFilter,
  theme: Schema.String,
  openDialogs: Schema.Array(Schema.String),
});
export type AppState = typeof AppState.Type;

export const PanelControlAction = Schema.Union([
  // Original panel commands, kept working for `ocean_panel_control`.
  Schema.Struct({ action: Schema.Literal("open") }),
  Schema.Struct({ action: Schema.Literal("close") }),
  Schema.Struct({
    action: Schema.Literal("select_tab"),
    tab: PanelControlTab,
  }),
  Schema.Struct({ action: Schema.Literal("open_thread"), threadId: ThreadId }),
  Schema.Struct({ action: Schema.Literal("focus_composer") }),
  // App-wide commands used by `ocean_ui`.
  Schema.Struct({ action: Schema.Literal("app_state") }),
  Schema.Struct({
    action: Schema.Literal("open_settings"),
    section: Schema.optional(Schema.String),
  }),
  Schema.Struct({ action: Schema.Literal("open_usage"), tab: Schema.optional(Schema.String) }),
  Schema.Struct({ action: Schema.Literal("set_navigator_filter"), filter: NavigatorFilter }),
  Schema.Struct({ action: Schema.Literal("toggle_navigator") }),
  Schema.Struct({ action: Schema.Literal("inspector_open") }),
  Schema.Struct({ action: Schema.Literal("inspector_close") }),
  Schema.Struct({ action: Schema.Literal("inspector_select_tab"), tab: PanelControlTab }),
  Schema.Struct({ action: Schema.Literal("set_theme"), theme: UiTheme }),
  Schema.Struct({ action: Schema.Literal("run_command"), command: Schema.String }),
  Schema.Struct({
    action: Schema.Literal("show_toast"),
    message: Schema.String,
    tone: Schema.optional(ToastTone),
  }),
]);
export type PanelControlAction = typeof PanelControlAction.Type;

/** `ocean_ui` takes the same commands; the old name is an alias for agents. */
export const UiAction = PanelControlAction;
export type UiAction = PanelControlAction;

export const PanelControlRequest = Schema.Struct({
  requestId: Schema.String,
  command: PanelControlAction,
});
export type PanelControlRequest = typeof PanelControlRequest.Type;

export const PanelControlResponse = Schema.Struct({
  requestId: Schema.String,
  applied: Schema.Boolean,
  /** Returned for an `app_state` request; absent for ordinary actions. */
  state: Schema.optionalKey(AppState),
});
export type PanelControlResponse = typeof PanelControlResponse.Type;
