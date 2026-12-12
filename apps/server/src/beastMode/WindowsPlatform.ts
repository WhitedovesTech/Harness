import { BeastModeError } from "@ocean/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import * as ServerConfig from "../config.ts";
import {
  BeastModePlatform,
  failed,
  makeRunner,
  type PcScreenshot,
  type PcWindow,
} from "./BeastModePlatform.ts";
import { WINDOWS_HELPER_SCRIPT } from "./windowsHelperScript.ts";

/** Screenshots are shrunk so a model reads them in one pass. */
const SCREENSHOT_MAX_EDGE = 1280;

const WindowRow = Schema.Struct({ id: Schema.String, app: Schema.String, title: Schema.String });

const HelperReply = Schema.Struct({
  ok: Schema.Boolean,
  error: Schema.optional(Schema.String),
  png: Schema.optional(Schema.String),
  imageWidth: Schema.optional(Schema.Number),
  imageHeight: Schema.optional(Schema.Number),
  screenX: Schema.optional(Schema.Number),
  screenY: Schema.optional(Schema.Number),
  screenWidth: Schema.optional(Schema.Number),
  screenHeight: Schema.optional(Schema.Number),
  windows: Schema.optional(Schema.Array(WindowRow)),
  window: Schema.optional(Schema.NullOr(WindowRow)),
});
type HelperReply = typeof HelperReply.Type;

const decodeReply = Schema.decodeUnknownOption(Schema.fromJsonString(HelperReply));
const encodeArgs = Schema.encodeUnknownSync(Schema.fromJsonString(Schema.Unknown));

const lastLine = (output: string) =>
  output
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter((line) => line !== "")
    .at(-1) ?? "";

export const layer = Layer.effect(
  BeastModePlatform,
  Effect.gen(function* () {
    const runCommand = yield* makeRunner;
    const config = yield* ServerConfig.ServerConfig;
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const scriptPath = path.join(config.stateDir, "beast-mode", "pc-helper.ps1");

    // Rewritten when the shipped script changes, so an update never runs a stale helper.
    const ensureScript = yield* Effect.cached(
      Effect.gen(function* () {
        yield* fileSystem.makeDirectory(path.dirname(scriptPath), { recursive: true });
        const current = yield* fileSystem
          .readFileString(scriptPath)
          .pipe(Effect.orElseSucceed(() => undefined));
        if (current !== WINDOWS_HELPER_SCRIPT) {
          yield* fileSystem.writeFileString(scriptPath, WINDOWS_HELPER_SCRIPT);
        }
      }),
    );

    const call = Effect.fn("WindowsPlatform.call")(function* (
      operation: string,
      args: Readonly<Record<string, unknown>>,
    ) {
      yield* ensureScript.pipe(Effect.mapError(() => failed("Could not prepare the helper.")));
      const result = yield* runCommand(
        "powershell.exe",
        ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", scriptPath],
        { BEAST_OP: operation, BEAST_ARGS: encodeArgs(args) },
      );
      const reply = decodeReply(lastLine(result.stdout));
      if (Option.isNone(reply)) {
        return yield* failed("The desktop helper gave no usable answer.");
      }
      if (!reply.value.ok) {
        return yield* reply.value.error === "not_found"
          ? new BeastModeError({ reason: "not_found" })
          : failed(reply.value.error ?? "The desktop helper failed.");
      }
      return reply.value;
    });

    const asWindow = (row: { id: string; app: string; title: string }): PcWindow => ({
      id: row.id,
      app: row.app,
      title: row.title,
    });

    const screenshot = Effect.fn("WindowsPlatform.screenshot")(function* () {
      const reply = yield* call("screenshot", { maxEdge: SCREENSHOT_MAX_EDGE });
      if (
        reply.png === undefined ||
        reply.imageWidth === undefined ||
        reply.imageHeight === undefined ||
        reply.screenX === undefined ||
        reply.screenY === undefined ||
        reply.screenWidth === undefined ||
        reply.screenHeight === undefined
      ) {
        return yield* failed("The screenshot was empty.");
      }
      return {
        pngBase64: reply.png,
        imageWidth: reply.imageWidth,
        imageHeight: reply.imageHeight,
        screenX: reply.screenX,
        screenY: reply.screenY,
        screenWidth: reply.screenWidth,
        screenHeight: reply.screenHeight,
      } satisfies PcScreenshot;
    });

    const windows = Effect.fn("WindowsPlatform.windows")(function* () {
      const reply = yield* call("windows", {});
      return (reply.windows ?? []).map(asWindow);
    });

    const foreground = Effect.fn("WindowsPlatform.foreground")(function* () {
      const reply = yield* call("foreground", {});
      return reply.window == null ? null : asWindow(reply.window);
    });

    return BeastModePlatform.of({
      name: "windows",
      supported: true,
      screenshot: screenshot(),
      windows: windows(),
      foreground: foreground(),
      focus: Effect.fn("WindowsPlatform.focus")(function* (target) {
        const reply = yield* call("focus", { target });
        if (reply.window == null) return yield* new BeastModeError({ reason: "not_found" });
        return asWindow(reply.window);
      }),
      click: Effect.fn("WindowsPlatform.click")(function* (input) {
        yield* call("click", input);
      }),
      type: Effect.fn("WindowsPlatform.type")(function* (text) {
        yield* call("type", { text });
      }),
      keys: Effect.fn("WindowsPlatform.keys")(function* (chord) {
        yield* call("keys", { keys: chord });
      }),
      scroll: Effect.fn("WindowsPlatform.scroll")(function* (input) {
        yield* call("scroll", {
          ...(input.x === undefined || input.y === undefined ? {} : { x: input.x, y: input.y }),
          dx: input.dx,
          dy: input.dy,
        });
      }),
      launch: Effect.fn("WindowsPlatform.launch")(function* (app) {
        yield* call("launch", { app });
      }),
    });
  }),
);
