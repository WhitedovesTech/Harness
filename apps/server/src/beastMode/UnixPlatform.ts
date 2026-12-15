import { BeastModeError, type BeastModeButton } from "@ocean/contracts";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as ServerConfig from "../config.ts";
import {
  BeastModePlatform,
  failed,
  makeRunner,
  pngSize,
  unsupported,
  type PcScreenshot,
  type PcWindow,
} from "./BeastModePlatform.ts";

const XDOTOOL_KEYS: Readonly<Record<string, string>> = {
  win: "super",
  enter: "Return",
  escape: "Escape",
  backspace: "BackSpace",
  delete: "Delete",
  insert: "Insert",
  pageup: "Prior",
  pagedown: "Next",
  tab: "Tab",
  up: "Up",
  down: "Down",
  left: "Left",
  right: "Right",
  home: "Home",
  end: "End",
};

const XDOTOOL_BUTTON: Record<BeastModeButton, string> = { left: "1", middle: "2", right: "3" };

const MAC_KEY_CODES: Readonly<Record<string, number>> = {
  enter: 36,
  tab: 48,
  space: 49,
  backspace: 51,
  escape: 53,
  left: 123,
  right: 124,
  down: 125,
  up: 126,
  delete: 117,
};

const MAC_MODIFIERS: Readonly<Record<string, string>> = {
  ctrl: "control down",
  shift: "shift down",
  alt: "option down",
  win: "command down",
};

const lines = (output: string) => output.split("\n").filter((line) => line.trim() !== "");

/** Both desktops run their commands without a shell and read a screenshot back from a temp file. */
const makeTools = Effect.gen(function* () {
  const runCommand = yield* makeRunner;
  const config = yield* ServerConfig.ServerConfig;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const random = yield* SecureRandom.SecureRandom;

  const run = Effect.fn("UnixPlatform.run")(function* (
    command: string,
    args: ReadonlyArray<string>,
  ) {
    const result = yield* runCommand(command, args);
    if (result.code !== 0) {
      return yield* failed(result.stderr.trim().split("\n").at(0) ?? `${command} failed.`);
    }
    return result.stdout;
  });

  const capture = Effect.fn("UnixPlatform.capture")(function* (
    command: string,
    args: (file: string) => ReadonlyArray<string>,
  ) {
    const directory = path.join(config.tempDir, "beast-mode");
    yield* fileSystem
      .makeDirectory(directory, { recursive: true })
      .pipe(Effect.mapError(() => failed("Could not prepare the screenshot folder.")));
    const file = path.join(directory, `${yield* random.uuidV4()}.png`);
    const bytes = yield* run(command, args(file)).pipe(
      Effect.andThen(
        fileSystem.readFile(file).pipe(Effect.mapError(() => failed("The screenshot was empty."))),
      ),
      Effect.ensuring(fileSystem.remove(file, { force: true }).pipe(Effect.ignore)),
    );
    const size = pngSize(bytes);
    if (size === undefined) return yield* failed("The screenshot was not a PNG.");
    return {
      pngBase64: Buffer.from(bytes).toString("base64"),
      imageWidth: size.width,
      imageHeight: size.height,
      screenX: 0,
      screenY: 0,
      screenWidth: size.width,
      screenHeight: size.height,
    } satisfies PcScreenshot;
  });

  return { run, capture };
});

const linux = Layer.effect(
  BeastModePlatform,
  Effect.gen(function* () {
    const { run, capture } = yield* makeTools;

    const windowOf = Effect.fn("UnixPlatform.windowOf")(function* (id: string) {
      const title = (yield* run("xdotool", ["getwindowname", id])).trim();
      const pid = (yield* run("xdotool", ["getwindowpid", id]).pipe(
        Effect.orElseSucceed(() => ""),
      )).trim();
      const app =
        pid === ""
          ? ""
          : (yield* run("ps", ["-p", pid, "-o", "comm="]).pipe(
              Effect.orElseSucceed(() => ""),
            )).trim();
      return { id, app, title } satisfies PcWindow;
    });

    const search = Effect.fn("UnixPlatform.search")(function* (name: string) {
      return lines(yield* run("xdotool", ["search", "--onlyvisible", "--name", name]));
    });

    const screenshot = capture("sh", (file) => [
      "-c",
      'grim "$0" 2>/dev/null || import -window root "$0" 2>/dev/null || scrot -o "$0"',
      file,
    ]);

    const windows = Effect.fn("UnixPlatform.windows")(function* () {
      const found = yield* Effect.forEach(
        (yield* search(".")).slice(0, 60),
        (id) => Effect.option(windowOf(id)),
        { concurrency: 4 },
      );
      return found.flatMap((row) =>
        row._tag === "Some" && row.value.title !== "" ? [row.value] : [],
      );
    });

    const foreground = Effect.fn("UnixPlatform.foreground")(function* () {
      const id = (yield* run("xdotool", ["getactivewindow"])).trim();
      return yield* windowOf(id);
    });

    return BeastModePlatform.of({
      name: "linux",
      supported: true,
      screenshot,
      windows: windows(),
      foreground: foreground().pipe(Effect.orElseSucceed(() => null)),
      focus: Effect.fn("UnixPlatform.focus")(function* (target) {
        const ids = /^\d+$/u.test(target)
          ? [target]
          : yield* search(target).pipe(Effect.orElseSucceed(() => []));
        const id = ids.at(0);
        if (id === undefined) return yield* new BeastModeError({ reason: "not_found" });
        yield* run("xdotool", ["windowactivate", id]);
        return yield* windowOf(id);
      }),
      click: Effect.fn("UnixPlatform.click")(function* ({ x, y, button, double }) {
        yield* run("xdotool", [
          "mousemove",
          String(x),
          String(y),
          "click",
          ...(double ? ["--repeat", "2"] : []),
          XDOTOOL_BUTTON[button],
        ]);
      }),
      type: Effect.fn("UnixPlatform.type")(function* (text) {
        yield* run("xdotool", ["type", "--delay", "12", "--", text]);
      }),
      keys: Effect.fn("UnixPlatform.keys")(function* (chord) {
        yield* run("xdotool", ["key", chord.map((key) => XDOTOOL_KEYS[key] ?? key).join("+")]);
      }),
      scroll: Effect.fn("UnixPlatform.scroll")(function* ({ x, y, dx, dy }) {
        if (x !== undefined && y !== undefined) {
          yield* run("xdotool", ["mousemove", String(x), String(y)]);
        }
        if (dy !== 0) {
          yield* run("xdotool", ["click", "--repeat", String(Math.abs(dy)), dy > 0 ? "5" : "4"]);
        }
        if (dx !== 0) {
          yield* run("xdotool", ["click", "--repeat", String(Math.abs(dx)), dx > 0 ? "7" : "6"]);
        }
      }),
      launch: Effect.fn("UnixPlatform.launch")(function* (app) {
        yield* run("sh", ["-c", 'nohup "$0" >/dev/null 2>&1 &', app]);
      }),
    });
  }),
);

const mac = Layer.effect(
  BeastModePlatform,
  Effect.gen(function* () {
    const { run, capture } = yield* makeTools;
    const osascript = (script: string, ...args: ReadonlyArray<string>) =>
      run("osascript", ["-e", `on run argv\n${script}\nend run`, ...args]);
    const appWindow = (name: string): PcWindow => ({ id: name, app: name, title: name });

    const windows = Effect.fn("UnixPlatform.windows")(function* () {
      const out = yield* osascript(
        'tell application "System Events" to get name of every application process whose background only is false',
      );
      return out
        .trim()
        .split(", ")
        .filter((name) => name !== "")
        .map(appWindow);
    });

    const foreground = Effect.fn("UnixPlatform.foreground")(function* () {
      const name = (yield* osascript(
        'tell application "System Events" to get name of first application process whose frontmost is true',
      )).trim();
      return name === "" ? null : appWindow(name);
    });

    return BeastModePlatform.of({
      name: "macos",
      supported: true,
      screenshot: capture("screencapture", (file) => ["-x", "-t", "png", file]),
      windows: windows(),
      foreground: foreground().pipe(Effect.orElseSucceed(() => null)),
      focus: Effect.fn("UnixPlatform.focus")(function* (target) {
        yield* osascript("tell application (item 1 of argv) to activate", target).pipe(
          Effect.mapError(() => new BeastModeError({ reason: "not_found" })),
        );
        return appWindow(target);
      }),
      click: Effect.fn("UnixPlatform.click")(function* () {
        return yield* unsupported("macOS (clicking needs a pointer driver Ocean does not ship)");
      }),
      type: Effect.fn("UnixPlatform.type")(function* (text) {
        yield* osascript('tell application "System Events" to keystroke (item 1 of argv)', text);
      }),
      keys: Effect.fn("UnixPlatform.keys")(function* (chord) {
        const key = chord.find((part) => !(part in MAC_MODIFIERS));
        if (key === undefined) return yield* failed("A chord needs a key.");
        const modifiers = chord.flatMap((part) => MAC_MODIFIERS[part] ?? []);
        const using = modifiers.length === 0 ? "" : ` using {${modifiers.join(", ")}}`;
        const code = MAC_KEY_CODES[key];
        if (code === undefined && [...key].length !== 1)
          return yield* failed(`Unknown key: ${key}`);
        yield* osascript(
          code === undefined
            ? `tell application "System Events" to keystroke (item 1 of argv)${using}`
            : `tell application "System Events" to key code ${code}${using}`,
          key,
        );
      }),
      scroll: Effect.fn("UnixPlatform.scroll")(function* () {
        return yield* unsupported("macOS (scrolling needs a pointer driver Ocean does not ship)");
      }),
      launch: Effect.fn("UnixPlatform.launch")(function* (app) {
        yield* run("open", app.includes("/") ? [app] : ["-a", app]);
      }),
    });
  }),
);

export const layer = (platform: "darwin" | "linux") => (platform === "darwin" ? mac : linux);
