import {
  BeastModeButton,
  BeastModeError,
  BeastModeIntent,
  OrchestratorMcpFailure,
} from "@ocean/contracts";
import * as Context from "effect/Context";
import * as Schema from "effect/Schema";
import { McpSchema, Tool, Toolkit } from "effect/ai";

import * as BeastModeService from "../../../beastMode/BeastModeService.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const dependencies = [
  McpInvocationContext.McpInvocationContext,
  ThreadManagementService.ThreadManagementService,
  BeastModeService.BeastModeService,
];

const failure = Schema.Union([BeastModeError, OrchestratorMcpFailure]);
const shared = { failure, failureMode: "return" as const, dependencies };

const Intent = BeastModeIntent.annotate({
  description:
    "What this will do. Be honest: delete, pay, send, system and elevate wait for the user's approval.",
});

const Point = {
  x: Schema.Int.annotate({ description: "Pixels from the left of the latest screenshot." }),
  y: Schema.Int.annotate({ description: "Pixels from the top of the latest screenshot." }),
};

const PcWindow = Schema.Struct({ id: Schema.String, app: Schema.String, title: Schema.String });

const annotations = (title: string, readonly: boolean) =>
  Context.make(Tool.Title, title).pipe(
    Context.add(Tool.Readonly, readonly),
    Context.add(Tool.Destructive, !readonly),
    Context.add(Tool.Idempotent, readonly),
    Context.add(Tool.OpenWorld, true),
    Context.add(McpSchema.EnabledWhen, McpInvocationContext.hiddenUnlessBeastMode),
  );

// Image tools fail with errors, not result values: the image registration builds the content.
export const PcScreenshotTool = Tool.make("ocean_pc_screenshot", {
  failure,
  dependencies,
  description:
    "Screenshot the user's screen (Beast Mode). Click and scroll coordinates are pixels of the latest screenshot.",
  success: Schema.Struct({
    screenshot: Schema.Struct({
      mimeType: Schema.Literal("image/png"),
      data: Schema.String,
      width: Schema.Int,
      height: Schema.Int,
    }),
  }),
}).annotateMerge(annotations("Screenshot the screen", true));

const PcWindowsTool = Tool.make("ocean_pc_windows", {
  ...shared,
  description: "List the user's open windows: id, app and title.",
  success: Schema.Struct({ windows: Schema.Array(PcWindow) }),
}).annotateMerge(annotations("List windows", true));

const PcFocusTool = Tool.make("ocean_pc_focus", {
  ...shared,
  description: "Bring a window to the front by id, app name or title text.",
  parameters: Schema.Struct({ window: Schema.String.check(Schema.isMinLength(1)) }),
  success: Schema.Struct({ window: PcWindow }),
}).annotateMerge(annotations("Focus a window", false));

const PcClickTool = Tool.make("ocean_pc_click", {
  ...shared,
  description: "Click at a point of the latest screenshot.",
  parameters: Schema.Struct({
    ...Point,
    button: Schema.optional(BeastModeButton),
    double: Schema.optional(Schema.Boolean),
    intent: Intent,
  }),
  success: Schema.Struct({}),
}).annotateMerge(annotations("Click", false));

const PcTypeTool = Tool.make("ocean_pc_type", {
  ...shared,
  description: "Type text into the focused window.",
  parameters: Schema.Struct({ text: Schema.String, intent: Intent }),
  success: Schema.Struct({}),
}).annotateMerge(annotations("Type text", false));

const PcKeysTool = Tool.make("ocean_pc_keys", {
  ...shared,
  description: "Press a key chord such as `ctrl+s`, `enter` or `alt+tab`.",
  parameters: Schema.Struct({ keys: Schema.String, intent: Intent }),
  success: Schema.Struct({}),
}).annotateMerge(annotations("Press keys", false));

const PcScrollTool = Tool.make("ocean_pc_scroll", {
  ...shared,
  description:
    "Scroll the wheel in wheel clicks: `dy` positive is down, `dx` positive is right. Give a point to scroll there.",
  parameters: Schema.Struct({
    x: Schema.optional(Point.x),
    y: Schema.optional(Point.y),
    dx: Schema.optional(Schema.Int),
    dy: Schema.optional(Schema.Int),
  }),
  success: Schema.Struct({}),
}).annotateMerge(annotations("Scroll", false));

const PcLaunchTool = Tool.make("ocean_pc_launch", {
  ...shared,
  description:
    "Start an app by name or path. Launching as administrator always needs the user's approval.",
  parameters: Schema.Struct({ app: Schema.String.check(Schema.isMinLength(1)), intent: Intent }),
  success: Schema.Struct({}),
}).annotateMerge(annotations("Launch an app", false));

export const BeastModeStandardToolkit = Toolkit.make(
  PcWindowsTool,
  PcFocusTool,
  PcClickTool,
  PcTypeTool,
  PcKeysTool,
  PcScrollTool,
  PcLaunchTool,
);

export const BeastModeScreenshotToolkit = Toolkit.make(PcScreenshotTool);
