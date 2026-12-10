import * as Effect from "effect/Effect";

import * as BeastModeService from "../../../beastMode/BeastModeService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { BeastModeScreenshotToolkit, BeastModeStandardToolkit } from "./tools.ts";

const withBeastMode = Effect.fn("BeastModeToolkit.withBeastMode")(function* <A, E>(
  use: (
    service: BeastModeService.BeastModeService["Service"],
    caller: BeastModeService.PcCaller,
  ) => Effect.Effect<A, E>,
) {
  const service = yield* BeastModeService.BeastModeService;
  const scope = yield* McpInvocationContext.McpInvocationContext;
  return yield* use(service, { threadId: scope.thread?.threadId ?? null });
});

// Looking at the screen needs a live thread; input also needs write access to it.
export const layerScreenshot = McpToolAccess.toLayer(BeastModeScreenshotToolkit, {
  ocean_pc_screenshot: McpToolAccess.readsAsCaller(() =>
    withBeastMode((service, caller) =>
      service.screenshot(caller).pipe(
        Effect.map((shot) => ({
          screenshot: {
            mimeType: "image/png" as const,
            data: shot.pngBase64,
            width: shot.imageWidth,
            height: shot.imageHeight,
          },
        })),
      ),
    ),
  ),
});

export const layerStandard = McpToolAccess.toLayer(BeastModeStandardToolkit, {
  ocean_pc_windows: McpToolAccess.readsAsCaller(() =>
    withBeastMode((service, caller) =>
      service.listWindows(caller).pipe(Effect.map((windows) => ({ windows }))),
    ),
  ),
  ocean_pc_focus: McpToolAccess.actsAsCaller(({ window }) =>
    withBeastMode((service, caller) =>
      service
        .focusWindow(caller, { target: window })
        .pipe(Effect.map((focused) => ({ window: focused }))),
    ),
  ),
  ocean_pc_click: McpToolAccess.actsAsCaller(({ x, y, button, double, intent }) =>
    withBeastMode((service, caller) =>
      service
        .click(caller, { x, y, button: button ?? "left", double: double ?? false, intent })
        .pipe(Effect.as({})),
    ),
  ),
  ocean_pc_type: McpToolAccess.actsAsCaller(({ text, intent }) =>
    withBeastMode((service, caller) =>
      service.typeText(caller, { text, intent }).pipe(Effect.as({})),
    ),
  ),
  ocean_pc_keys: McpToolAccess.actsAsCaller(({ keys, intent }) =>
    withBeastMode((service, caller) =>
      service.pressKeys(caller, { keys, intent }).pipe(Effect.as({})),
    ),
  ),
  ocean_pc_scroll: McpToolAccess.actsAsCaller(({ x, y, dx, dy }) =>
    withBeastMode((service, caller) =>
      service.scroll(caller, { x, y, dx: dx ?? 0, dy: dy ?? 0 }).pipe(Effect.as({})),
    ),
  ),
  ocean_pc_launch: McpToolAccess.actsAsCaller(({ app, intent }) =>
    withBeastMode((service, caller) =>
      service.launchApp(caller, { app, intent }).pipe(Effect.as({})),
    ),
  ),
});
