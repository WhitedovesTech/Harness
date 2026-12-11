import { AppState, OrchestratorMcpFailure } from "@ocean/contracts";
import * as Schema from "effect/Schema";
import { McpSchema, Tool, Toolkit } from "effect/ai";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as PanelControl from "../../PanelControl.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";

/**
 * One flat `action` enum plus one optional `value` keeps this usable by small
 * models: `value` carries the tab, section, filter, theme, command or message
 * the action needs. Values are case-insensitive and common synonyms work.
 */
const actions = [
  "open_thread",
  "open_settings",
  "open_usage",
  "set_navigator_filter",
  "toggle_navigator",
  "inspector_open",
  "inspector_close",
  "inspector_select_tab",
  "focus_composer",
  "set_theme",
  "run_command",
  "show_toast",
  "app_state",
  // Legacy panel actions, kept so old `ocean_panel_control` calls keep working.
  "open",
  "close",
  "select_tab",
] as const;

export const UiActionInput = Schema.Struct({
  action: Schema.Literals([...actions]).annotate({
    description:
      "What to do. open_thread needs threadId (or value). inspector_select_tab/select_tab need a tab in value (browser, changes, terminal, files, workflow). set_theme needs value light/dark/system. set_navigator_filter needs value all/running/attention. run_command needs value such as 'usage.open'. show_toast needs value = the message.",
  }),
  value: Schema.optional(Schema.String).annotate({
    description:
      "The tab, section, filter, theme, command or toast message for `action`, when it needs one. Case-insensitive; synonyms like 'agents' (workflow) and 'auto' (system theme) work.",
  }),
  tab: Schema.optional(Schema.String).annotate({
    description: "Legacy alias for `value` on tab actions, from the old panel-control tool.",
  }),
  threadId: Schema.optional(Schema.String).annotate({
    description: "For open_thread: the related thread to open in the panel.",
  }),
  tone: Schema.optional(Schema.String).annotate({
    description: "For show_toast: info, success, warning or error. Defaults to info.",
  }),
});

const UiSuccess = Schema.Struct({
  applied: Schema.Literal(true),
  action: Schema.Literals([...actions]),
  state: Schema.optionalKey(AppState),
});

const shared = {
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    PanelControl.PanelControl,
  ],
};

const AppStateTool = Tool.make("ocean_app_state", {
  ...shared,
  description:
    "Read what the user currently sees in Ocean: screen, open thread, inspector tab, navigator filter, theme, and open dialogs. Call this before acting when you are unsure where the user is. Example: {} returns {screen:'thread', inspectorTab:'files', ...}.",
  parameters: Schema.Struct({
    threadId: Schema.optional(Schema.String).annotate({
      description: "Ignored. The client viewing the calling thread is always used.",
    }),
  }),
  success: AppState,
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const UiTool = Tool.make("ocean_ui", {
  ...shared,
  description:
    "Control the Ocean app the user is looking at with one `action` and an optional `value`. Example: {action:'inspector_select_tab', value:'files'}. Actions are idempotent and the client acknowledges each one; use ocean_app_state to see the result.",
  parameters: UiActionInput,
  success: UiSuccess,
})
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

/** Old name for `ocean_ui`. Keep it advertised so existing agents do not break. */
const PanelControlTool = Tool.make("ocean_panel_control", {
  ...shared,
  description:
    "Alias for ocean_ui. Control the Ocean app the user is looking at with one `action` and an optional `value`. Example: {action:'select_tab', value:'files'} still works, as does {action:'inspector_select_tab', value:'files'}.",
  parameters: UiActionInput,
  success: UiSuccess,
})
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

export const UiToolkit = Toolkit.make(AppStateTool, UiTool, PanelControlTool);
