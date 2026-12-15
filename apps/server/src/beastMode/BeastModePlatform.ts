import { BeastModeError, type BeastModeButton } from "@ocean/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

/** One screenshot of the primary display, in pixels of the image the agent sees. */
export interface PcScreenshot {
  readonly pngBase64: string;
  readonly imageWidth: number;
  readonly imageHeight: number;
  /** The display's own pixels, which input coordinates are in. */
  readonly screenX: number;
  readonly screenY: number;
  readonly screenWidth: number;
  readonly screenHeight: number;
}

export interface PcWindow {
  readonly id: string;
  readonly app: string;
  readonly title: string;
}

/**
 * The OS side of Beast Mode: everything that touches the real screen, mouse and keyboard. A
 * platform fails with a `BeastModeError` and never interprets what an action means; approval,
 * auditing and the kill switch live in `BeastModeService`. Tests replace this service, so no test
 * may reach a real implementation.
 */
export class BeastModePlatform extends Context.Service<
  BeastModePlatform,
  {
    readonly name: string;
    readonly supported: boolean;
    readonly screenshot: Effect.Effect<PcScreenshot, BeastModeError>;
    readonly windows: Effect.Effect<ReadonlyArray<PcWindow>, BeastModeError>;
    readonly foreground: Effect.Effect<PcWindow | null, BeastModeError>;
    /** `target` is a window id, a title fragment or an app name. */
    readonly focus: (target: string) => Effect.Effect<PcWindow, BeastModeError>;
    readonly click: (input: {
      readonly x: number;
      readonly y: number;
      readonly button: BeastModeButton;
      readonly double: boolean;
    }) => Effect.Effect<void, BeastModeError>;
    readonly type: (text: string) => Effect.Effect<void, BeastModeError>;
    /** A chord such as `ctrl+shift+t`, already normalized to lowercase names. */
    readonly keys: (chord: ReadonlyArray<string>) => Effect.Effect<void, BeastModeError>;
    readonly scroll: (input: {
      readonly x: number | undefined;
      readonly y: number | undefined;
      readonly dx: number;
      readonly dy: number;
    }) => Effect.Effect<void, BeastModeError>;
    readonly launch: (app: string) => Effect.Effect<void, BeastModeError>;
  }
>()("ocean/beastMode/BeastModePlatform") {}

export const unsupported = (platform: string) =>
  new BeastModeError({
    reason: "unsupported_platform",
    detail: `Beast Mode cannot control the desktop on ${platform} yet.`,
  });

export const failed = (detail: string) => new BeastModeError({ reason: "failed", detail });

const COMMAND_TIMEOUT = "30 seconds";

interface CommandResult {
  readonly stdout: string;
  readonly stderr: string;
  readonly code: number;
}

/** Runs programs without a shell. A program that is missing or hangs fails with its name. */
export const makeRunner = Effect.gen(function* () {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  return Effect.fn("BeastModePlatform.runCommand")(function* (
    command: string,
    args: ReadonlyArray<string>,
    environment?: Record<string, string>,
  ) {
    return yield* Effect.scoped(
      Effect.gen(function* () {
        const handle = yield* spawner.spawn(
          ChildProcess.make(command, args, {
            stdin: "ignore",
            stdout: "pipe",
            stderr: "pipe",
            shell: false,
            ...(environment === undefined ? {} : { env: environment, extendEnv: true }),
          }),
        );
        const [stdout, stderr, code] = yield* Effect.all(
          [
            handle.stdout.pipe(Stream.decodeText(), Stream.mkString),
            handle.stderr.pipe(Stream.decodeText(), Stream.mkString),
            handle.exitCode,
          ],
          { concurrency: "unbounded" },
        );
        return { stdout, stderr, code: Number(code) } satisfies CommandResult;
      }),
    ).pipe(
      Effect.timeout(COMMAND_TIMEOUT),
      Effect.mapError((cause) =>
        failed(
          cause instanceof Error && cause.name === "TimeoutError"
            ? `${command} took too long.`
            : `${command} could not run.`,
        ),
      ),
    );
  });
});

/** Dimensions are in bytes 16 to 23 of a PNG's first chunk. */
export const pngSize = (bytes: Uint8Array) => {
  if (bytes.byteLength < 24) return undefined;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return { width: view.getUint32(16), height: view.getUint32(20) };
};

const MODIFIERS = new Set(["ctrl", "shift", "alt", "win"]);

const KEY_ALIASES: Readonly<Record<string, string>> = {
  control: "ctrl",
  option: "alt",
  opt: "alt",
  cmd: "win",
  command: "win",
  meta: "win",
  super: "win",
  windows: "win",
  return: "enter",
  esc: "escape",
  del: "delete",
  ins: "insert",
  pgup: "pageup",
  pgdn: "pagedown",
  " ": "space",
  plus: "+",
};

/**
 * `Ctrl + S`, `ctrl+shift+t` and `Enter` become lowercase key names with modifiers first, so
 * every platform presses the same chord. An empty or malformed chord is `undefined`.
 */
export const normalizeChord = (chord: string): ReadonlyArray<string> | undefined => {
  const parts = chord
    .split("+")
    .map((part) => part.trim().toLowerCase())
    .map((part) => KEY_ALIASES[part] ?? part);
  if (parts.length === 0 || parts.length > 5 || parts.some((part) => part === "")) {
    return chord.trim() === "+" ? ["+"] : undefined;
  }
  const modifiers = parts.filter((part) => MODIFIERS.has(part));
  const keys = parts.filter((part) => !MODIFIERS.has(part));
  if (keys.length > 1 || (keys.length === 0 && modifiers.length === 0)) return undefined;
  return [...new Set(modifiers), ...keys];
};
