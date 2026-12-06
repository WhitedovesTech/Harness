import * as Schema from "effect/Schema";
import { ThreadId } from "./baseSchemas.ts";

export const PanelControlTab = Schema.Literals([
  "browser",
  "changes",
  "terminal",
  "files",
  "workflow",
]);

export const PanelControlAction = Schema.Union([
  Schema.Struct({ action: Schema.Literal("open") }),
  Schema.Struct({ action: Schema.Literal("close") }),
  Schema.Struct({
    action: Schema.Literal("select_tab"),
    tab: PanelControlTab,
  }),
  Schema.Struct({ action: Schema.Literal("open_thread"), threadId: ThreadId }),
  Schema.Struct({ action: Schema.Literal("focus_composer") }),
]);
export type PanelControlAction = typeof PanelControlAction.Type;

export const PanelControlRequest = Schema.Struct({
  requestId: Schema.String,
  command: PanelControlAction,
});
export type PanelControlRequest = typeof PanelControlRequest.Type;

export const PanelControlResponse = Schema.Struct({
  requestId: Schema.String,
  applied: Schema.Boolean,
});
export type PanelControlResponse = typeof PanelControlResponse.Type;
