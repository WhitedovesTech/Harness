import {
  BEAST_MODE_APPROVAL_INTENTS,
  BeastModeError,
  type BeastModeApproval,
  type BeastModeApprovalStatus,
  type BeastModeAnswerApprovalInput,
  type BeastModeAuditEntry,
  type BeastModeAuditResult,
  type BeastModeAuditResultList,
  type BeastModeButton,
  type BeastModeIntent,
  type BeastModeLiveFrame,
  type BeastModeState,
  type BeastModeTool,
  type ServerSettingsPatch,
  type ThreadId,
} from "@ocean/contracts";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";

import * as ServerSettings from "../serverSettings.ts";
import { makeAuditLog } from "./BeastModeAuditLog.ts";
import {
  BeastModePlatform,
  normalizeChord,
  type PcScreenshot,
  type PcWindow,
} from "./BeastModePlatform.ts";

const APPROVAL_TIMEOUT = "5 minutes";
const MAX_TYPED_CHARACTERS = 4000;
const MAX_COORDINATE = 32_767;
const MAX_SCROLL_CLICKS = 50;
const DEFAULT_AUDIT_PAGE = 100;

/** Who an action is for: the thread whose agent asked, or nobody for a client's own call. */
export interface PcCaller {
  readonly threadId: ThreadId | null;
}

type AuditArgs = BeastModeAuditEntry["args"];

const ELEVATION_PATTERN =
  /(?:\brun\s*as\b|\brunas\b|\bas\s+admin(?:istrator)?\b|\bsudo\b|\bgsudo\b|\bpkexec\b|\bdoas\b|\belevat|-verb\b|\buac\b)/iu;

/** Launching "as administrator" is elevation however the agent labels it. */
const looksLikeElevation = (app: string) => ELEVATION_PATTERN.test(app);

export const requiresApproval = (intent: BeastModeIntent) =>
  BEAST_MODE_APPROVAL_INTENTS.has(intent);

const normalizeApp = (value: string) =>
  value
    .trim()
    .toLowerCase()
    .replace(/^.*[\\/]/u, "")
    .replace(/\.(?:exe|app|lnk|bat|cmd)$/u, "");

/** An allowlist entry names an app (`chrome`, `Notepad.exe`, a full path) or a window title fragment. */
const appIsAllowed = (
  allowed: ReadonlyArray<string>,
  candidates: { readonly app: string; readonly title?: string },
) =>
  allowed.length === 0 ||
  allowed.some((entry) => {
    const wanted = normalizeApp(entry);
    return (
      normalizeApp(candidates.app) === wanted ||
      (candidates.title !== undefined &&
        candidates.title.toLowerCase().includes(entry.trim().toLowerCase()))
    );
  });

/**
 * The generic settings RPC must never turn Beast Mode on: only `beastMode.enable` does, after the
 * user's explicit permission action. It may still change which apps are allowed.
 */
export const withoutBeastModeEnable = (patch: ServerSettingsPatch): ServerSettingsPatch => {
  if (patch.beastMode === undefined) return patch;
  const { enabled: _enabled, enabledAt: _enabledAt, ...rest } = patch.beastMode;
  return { ...patch, beastMode: rest };
};

const redactedKey = (chord: ReadonlyArray<string>) => {
  const isPlainCharacter = chord.length === 1 && [...chord[0]!].length === 1;
  return isPlainCharacter ? "[character]" : chord.join("+");
};

const failure = (reason: BeastModeError["reason"], detail?: string) =>
  new BeastModeError({ reason, ...(detail === undefined ? {} : { detail }) });

const truncate = (value: string, max: number) =>
  value.length > max ? `${value.slice(0, max - 1)}â€¦` : value;

export class BeastModeService extends Context.Service<
  BeastModeService,
  {
    readonly getState: Effect.Effect<BeastModeState, BeastModeError>;
    /** The current state, then a new one after every change: on or off, an approval asked or answered, an action. */
    readonly subscribe: Stream.Stream<BeastModeState, BeastModeError>;
    /** Only the explicit permission action calls this. */
    readonly enable: Effect.Effect<BeastModeState, BeastModeError>;
    /**
     * The kill switch: disables Beast Mode, cancels every action in flight and every approval
     * waiting, and rejects new actions until `enable`. It cannot fail.
     */
    readonly stop: Effect.Effect<BeastModeState>;
    readonly answerApproval: (
      input: BeastModeAnswerApprovalInput,
    ) => Effect.Effect<BeastModeState, BeastModeError>;
    readonly readAudit: (limit?: number) => Effect.Effect<BeastModeAuditResultList>;
    /**
     * A look at the screen for a viewer, or null while Beast Mode is off. It is not an agent
     * action: it is not audited, never moves the click coordinate scale, and the client asks only
     * while the live view is on screen.
     */
    readonly liveFrame: Effect.Effect<BeastModeLiveFrame | null, BeastModeError>;
    /** True while actions run: enabled and not stopped. The MCP tools list on it. */
    readonly isActive: Effect.Effect<boolean>;
    readonly screenshot: (caller: PcCaller) => Effect.Effect<PcScreenshot, BeastModeError>;
    readonly listWindows: (
      caller: PcCaller,
    ) => Effect.Effect<ReadonlyArray<PcWindow>, BeastModeError>;
    readonly focusWindow: (
      caller: PcCaller,
      input: { readonly target: string },
    ) => Effect.Effect<PcWindow, BeastModeError>;
    readonly click: (
      caller: PcCaller,
      input: {
        readonly x: number;
        readonly y: number;
        readonly button: BeastModeButton;
        readonly double: boolean;
        readonly intent: BeastModeIntent;
      },
    ) => Effect.Effect<void, BeastModeError>;
    readonly typeText: (
      caller: PcCaller,
      input: { readonly text: string; readonly intent: BeastModeIntent },
    ) => Effect.Effect<void, BeastModeError>;
    readonly pressKeys: (
      caller: PcCaller,
      input: { readonly keys: string; readonly intent: BeastModeIntent },
    ) => Effect.Effect<void, BeastModeError>;
    readonly scroll: (
      caller: PcCaller,
      input: {
        readonly x?: number | undefined;
        readonly y?: number | undefined;
        readonly dx: number;
        readonly dy: number;
      },
    ) => Effect.Effect<void, BeastModeError>;
    readonly launchApp: (
      caller: PcCaller,
      input: { readonly app: string; readonly intent: BeastModeIntent },
    ) => Effect.Effect<void, BeastModeError>;
  }
>()("ocean/beastMode/BeastModeService") {}

interface Pending {
  readonly approval: BeastModeApproval;
  readonly answer: Deferred.Deferred<"approve" | "deny">;
}

interface Action<A> {
  readonly caller: PcCaller;
  readonly tool: BeastModeTool;
  readonly args: AuditArgs;
  readonly intent?: BeastModeIntent | undefined;
  /** Without typed text: this is what the user reads when asked to approve. */
  readonly summary: string;
  /** Checked against the allowlist: input goes to the focused window, so that window must be allowed. */
  readonly needsAllowedForeground?: boolean;
  readonly allowedTarget?: string | undefined;
  readonly run: Effect.Effect<A, BeastModeError>;
}

const make = Effect.gen(function* () {
  const settings = yield* ServerSettings.ServerSettingsService;
  const platform = yield* BeastModePlatform;
  const random = yield* SecureRandom.SecureRandom;
  const audit = yield* makeAuditLog();

  const changes = yield* PubSub.unbounded<void>();
  const changed = PubSub.publish(changes, undefined).pipe(Effect.asVoid);
  const lastAction = yield* Ref.make<BeastModeAuditEntry | null>(null);

  // Off after every start, whatever was saved: only `enable` turns it on, so a restart never
  // leaves a computer under an agent's control.
  const killed = yield* Ref.make(true);
  const killSwitch = yield* Ref.make(yield* Deferred.make<void>());
  const pending = yield* Ref.make<ReadonlyMap<string, Pending>>(new Map());
  const lastScreenshot = yield* Ref.make<
    | {
        readonly screenX: number;
        readonly screenY: number;
        readonly scaleX: number;
        readonly scaleY: number;
        readonly width: number;
        readonly height: number;
      }
    | undefined
  >(undefined);

  const readSettings = settings.getSettings.pipe(
    Effect.map((all) => all.beastMode),
    Effect.mapError((cause) => failure("failed", `Could not read settings: ${cause.message}`)),
  );

  const isActive = Effect.gen(function* () {
    if (yield* Ref.get(killed)) return false;
    return yield* readSettings.pipe(
      Effect.map((beastMode) => beastMode.enabled),
      Effect.orElseSucceed(() => false),
    );
  });

  const state = Effect.gen(function* () {
    const beastMode = yield* readSettings;
    const waiting = yield* Ref.get(pending);
    return {
      enabled: yield* isActive,
      enabledAt: beastMode.enabledAt,
      allowedApps: beastMode.allowedApps,
      supported: platform.supported,
      platform: platform.name,
      pendingApprovals: [...waiting.values()].map((entry) => entry.approval),
      auditLogPath: audit.file,
      lastAction: yield* Ref.get(lastAction),
    } satisfies BeastModeState;
  });

  const writeBeastMode = (beastMode: NonNullable<ServerSettingsPatch["beastMode"]>) =>
    settings
      .updateSettings({ beastMode })
      .pipe(
        Effect.mapError((cause) => failure("failed", `Could not save settings: ${cause.message}`)),
      );

  const resetOnStart = readSettings.pipe(
    Effect.flatMap((beastMode) =>
      beastMode.enabled ? writeBeastMode({ enabled: false }) : Effect.void,
    ),
    Effect.catch((error) =>
      Effect.logWarning("Beast Mode stays off, but turning it off could not be saved", {
        reason: error.reason,
      }),
    ),
  );
  yield* resetOnStart;

  const nowIso = DateTime.now.pipe(Effect.map(DateTime.formatIso));

  const requestApproval = Effect.fn("BeastModeService.requestApproval")(function* (
    caller: PcCaller,
    tool: BeastModeTool,
    intent: BeastModeIntent,
    summary: string,
  ) {
    const id = yield* random.uuidV4();
    const answer = yield* Deferred.make<"approve" | "deny">();
    const approval: BeastModeApproval = {
      id,
      threadId: caller.threadId,
      tool,
      intent,
      summary,
      requestedAt: yield* nowIso,
    };
    const remove = Ref.update(pending, (current) => {
      const next = new Map(current);
      next.delete(id);
      return next;
    }).pipe(Effect.andThen(changed));
    yield* Ref.update(pending, (current) => new Map(current).set(id, { approval, answer }));
    yield* changed;
    return yield* Deferred.await(answer).pipe(
      Effect.timeoutOption(APPROVAL_TIMEOUT),
      Effect.ensuring(remove),
    );
  });

  const resultOf = (error: BeastModeError): BeastModeAuditResult => {
    switch (error.reason) {
      case "approval_denied":
      case "approval_timeout":
        return "denied";
      case "cancelled":
        return "cancelled";
      case "disabled":
      case "app_not_allowed":
      case "invalid_argument":
        return "rejected";
      default:
        return "error";
    }
  };

  const approvalOf = (error: BeastModeError): BeastModeApprovalStatus | undefined =>
    error.reason === "approval_denied"
      ? "denied"
      : error.reason === "approval_timeout"
        ? "timed_out"
        : undefined;

  const perform = Effect.fn("BeastModeService.perform")(function* <A>(action: Action<A>) {
    const approval = yield* Ref.make<BeastModeApprovalStatus>("not_required");
    const id = yield* random.uuidV4();
    const at = yield* nowIso;
    const record = (result: BeastModeAuditResult, detail?: string) =>
      Ref.get(approval).pipe(
        Effect.flatMap((status) => {
          const entry: BeastModeAuditEntry = {
            id,
            at,
            threadId: action.caller.threadId,
            tool: action.tool,
            args: action.args,
            ...(action.intent === undefined ? {} : { intent: action.intent }),
            approval: status,
            result,
            ...(detail === undefined ? {} : { detail }),
          };
          return audit
            .append(entry)
            .pipe(Effect.andThen(Ref.set(lastAction, entry)), Effect.andThen(changed));
        }),
      );

    if (!(yield* isActive)) {
      yield* record("rejected", "disabled");
      return yield* failure("disabled");
    }
    const kill = yield* Ref.get(killSwitch);

    const guarded = Effect.gen(function* () {
      const beastMode = yield* readSettings;
      if (action.allowedTarget !== undefined && beastMode.allowedApps.length > 0) {
        if (!appIsAllowed(beastMode.allowedApps, { app: action.allowedTarget })) {
          return yield* failure("app_not_allowed");
        }
      }
      if (action.needsAllowedForeground === true && beastMode.allowedApps.length > 0) {
        const front = yield* platform.foreground;
        if (front === null || !appIsAllowed(beastMode.allowedApps, front)) {
          return yield* failure("app_not_allowed");
        }
      }
      if (action.intent !== undefined && requiresApproval(action.intent)) {
        const front = yield* platform.foreground.pipe(Effect.orElseSucceed(() => null));
        const context = front === null ? "" : ` in ${front.app}: ${truncate(front.title, 80)}`;
        const answer = yield* requestApproval(
          action.caller,
          action.tool,
          action.intent,
          `${action.summary}${context}`,
        );
        if (Option.isNone(answer)) return yield* failure("approval_timeout");
        if (answer.value === "deny") return yield* failure("approval_denied");
        yield* Ref.set(approval, "approved");
        if (action.needsAllowedForeground === true) {
          const current = yield* platform.foreground;
          if (current?.id !== front?.id || current?.app !== front?.app) {
            return yield* failure("app_not_allowed", "The foreground app changed during approval.");
          }
        }
      }
      return yield* action.run;
    });

    const cancelled = Deferred.await(kill).pipe(Effect.andThen(Effect.fail(failure("cancelled"))));
    const exit = yield* guarded.pipe(Effect.raceFirst(cancelled), Effect.exit);

    if (Exit.isSuccess(exit)) {
      yield* record("ok");
      return exit.value;
    }
    const error = Cause.findErrorOption(exit.cause);
    if (Option.isSome(error)) {
      const denied = approvalOf(error.value);
      if (denied !== undefined) yield* Ref.set(approval, denied);
      yield* record(resultOf(error.value), error.value.reason);
      return yield* error.value;
    }
    yield* record("cancelled", "interrupted");
    return yield* Effect.failCause(exit.cause);
  });

  const toScreenPoint = Effect.fn("BeastModeService.toScreenPoint")(function* (
    x: number,
    y: number,
  ) {
    if (
      !Number.isFinite(x) ||
      !Number.isFinite(y) ||
      x < 0 ||
      y < 0 ||
      x > MAX_COORDINATE ||
      y > MAX_COORDINATE
    ) {
      return yield* failure("invalid_argument", "Coordinates must be non-negative numbers.");
    }
    const shot = yield* Ref.get(lastScreenshot);
    if (shot === undefined) {
      return yield* failure(
        "invalid_argument",
        "Take a screenshot first: coordinates are pixels of the latest one.",
      );
    }
    if (x > shot.width || y > shot.height) {
      return yield* failure(
        "invalid_argument",
        `That point is outside the latest screenshot (${shot.width}x${shot.height}).`,
      );
    }
    return { x: Math.round(x * shot.scaleX + shot.screenX), y: Math.round(y * shot.scaleY + shot.screenY) };
  });

  const clamp = (value: number, max: number) => Math.max(-max, Math.min(max, Math.round(value)));

  const matchWindow = (all: ReadonlyArray<PcWindow>, target: string) =>
    all.find((window) => window.id === target) ??
    all.find((window) => normalizeApp(window.app) === normalizeApp(target)) ??
    all.find((window) => window.title.toLowerCase().includes(target.toLowerCase()));

  const enable = Effect.gen(function* () {
    if (!platform.supported) {
      return yield* failure("unsupported_platform", `Beast Mode cannot control ${platform.name}.`);
    }
    yield* writeBeastMode({ enabled: true, enabledAt: yield* nowIso });
    yield* Ref.set(killSwitch, yield* Deferred.make<void>());
    yield* Ref.set(killed, false);
    yield* changed;
    return yield* state;
  }).pipe(Effect.withSpan("BeastModeService.enable"));

  const stop = Effect.gen(function* () {
    // In memory first: nothing may run while the setting is still being saved.
    yield* Ref.set(killed, true);
    yield* Deferred.succeed(yield* Ref.get(killSwitch), undefined);
    yield* writeBeastMode({ enabled: false }).pipe(
      Effect.catch((error) =>
        Effect.logWarning("Beast Mode stopped, but turning it off could not be saved", {
          reason: error.reason,
        }),
      ),
    );
    return yield* state.pipe(
      Effect.orElseSucceed((): BeastModeState => ({
        enabled: false,
        enabledAt: null,
        allowedApps: [],
        supported: platform.supported,
        platform: platform.name,
        pendingApprovals: [],
        auditLogPath: audit.file,
        lastAction: null,
      })),
      Effect.tap(() => changed),
    );
  }).pipe(Effect.withSpan("BeastModeService.stop"));

  const subscribe = Stream.unwrap(
    Effect.gen(function* () {
      // Subscribe before reading so a change during the read is not lost.
      const subscription = yield* PubSub.subscribe(changes);
      const settingsChanges = yield* settings.subscribeChanges;
      return Stream.concat(
        Stream.fromEffect(state),
        Stream.merge(Stream.fromSubscription(subscription), settingsChanges).pipe(
          Stream.mapEffect(() => state),
        ),
      );
    }),
  ).pipe(
    Stream.changesWith(
      (a, b) =>
        a.enabled === b.enabled &&
        a.lastAction?.id === b.lastAction?.id &&
        a.allowedApps.join("|") === b.allowedApps.join("|") &&
        a.pendingApprovals.map((approval) => approval.id).join() ===
          b.pendingApprovals.map((approval) => approval.id).join(),
    ),
  );

  const liveFrame = Effect.gen(function* () {
    const kill = yield* Ref.get(killSwitch);
    if (!(yield* isActive)) return null;
    const shot = yield* platform.screenshot.pipe(
      Effect.raceFirst(Deferred.await(kill).pipe(Effect.as(null))),
    );
    if (shot === null) return null;
    return {
      at: yield* nowIso,
      pngBase64: shot.pngBase64,
      imageWidth: shot.imageWidth,
      imageHeight: shot.imageHeight,
    } satisfies BeastModeLiveFrame;
  }).pipe(Effect.withSpan("BeastModeService.liveFrame"));

  return BeastModeService.of({
    getState: state,
    liveFrame,
    subscribe,
    isActive,
    enable,
    stop,
    answerApproval: Effect.fn("BeastModeService.answerApproval")(function* (input) {
      const entry = (yield* Ref.get(pending)).get(input.id);
      if (entry === undefined) {
        return yield* failure("not_found", "That request already ended.");
      }
      yield* Deferred.succeed(entry.answer, input.decision);
      return yield* state;
    }),
    readAudit: Effect.fn("BeastModeService.readAudit")(function* (limit) {
      return yield* audit.recent(limit ?? DEFAULT_AUDIT_PAGE);
    }),
    screenshot: Effect.fn("BeastModeService.screenshot")(function* (caller) {
      return yield* perform({
        caller,
        tool: "screenshot",
        args: {},
        summary: "Take a screenshot",
        run: platform.screenshot.pipe(
          Effect.tap((shot) =>
            Ref.set(lastScreenshot, {
              screenX: shot.screenX,
              screenY: shot.screenY,
              scaleX: shot.screenWidth / shot.imageWidth,
              scaleY: shot.screenHeight / shot.imageHeight,
              width: shot.imageWidth,
              height: shot.imageHeight,
            }),
          ),
        ),
      });
    }),
    listWindows: Effect.fn("BeastModeService.listWindows")(function* (caller) {
      return yield* perform({
        caller,
        tool: "windows",
        args: {},
        summary: "List open windows",
        run: platform.windows,
      });
    }),
    focusWindow: Effect.fn("BeastModeService.focusWindow")(function* (caller, { target }) {
      return yield* perform({
        caller,
        tool: "focus",
        args: { target: truncate(target, 200) },
        summary: `Focus ${truncate(target, 80)}`,
        run: Effect.gen(function* () {
          const { allowedApps } = yield* readSettings;
          // Checked before focusing, so a window outside the list is never brought forward.
          if (allowedApps.length > 0) {
            const match = matchWindow(yield* platform.windows, target);
            if (match === undefined || !appIsAllowed(allowedApps, match)) {
              return yield* failure("app_not_allowed");
            }
            return yield* platform.focus(match.id);
          }
          return yield* platform.focus(target);
        }),
      });
    }),
    click: Effect.fn("BeastModeService.click")(function* (
      caller,
      { x, y, button, double, intent },
    ) {
      return yield* perform({
        caller,
        tool: "click",
        args: { x, y, button, double },
        intent,
        summary: `${double ? "Double-click" : "Click"} (${x}, ${y}) with the ${button} button`,
        needsAllowedForeground: true,
        run: Effect.gen(function* () {
          const point = yield* toScreenPoint(x, y);
          return yield* platform.click({ ...point, button, double });
        }),
      });
    }),
    typeText: Effect.fn("BeastModeService.typeText")(function* (caller, { text, intent }) {
      const length = [...text].length;
      return yield* perform({
        caller,
        tool: "type",
        args: { length },
        intent,
        summary: `Type ${length} characters`,
        needsAllowedForeground: true,
        run:
          length === 0 || length > MAX_TYPED_CHARACTERS
            ? Effect.fail(
                failure("invalid_argument", `Type 1 to ${MAX_TYPED_CHARACTERS} characters.`),
              )
            : platform.type(text),
      });
    }),
    pressKeys: Effect.fn("BeastModeService.pressKeys")(function* (caller, { keys, intent }) {
      const chord = normalizeChord(keys);
      return yield* perform({
        caller,
        tool: "keys",
        args: { keys: chord === undefined ? "[invalid]" : redactedKey(chord) },
        intent,
        summary: `Press ${chord === undefined ? "keys" : chord.join("+")}`,
        needsAllowedForeground: true,
        run:
          chord === undefined
            ? Effect.fail(
                failure("invalid_argument", "Give keys like `ctrl+s`, `enter` or `alt+f4`."),
              )
            : platform.keys(chord),
      });
    }),
    scroll: Effect.fn("BeastModeService.scroll")(function* (caller, { x, y, dx, dy }) {
      return yield* perform({
        caller,
        tool: "scroll",
        args: { ...(x === undefined || y === undefined ? {} : { x, y }), dx, dy },
        summary: `Scroll by (${dx}, ${dy})`,
        needsAllowedForeground: true,
        run: Effect.gen(function* () {
          const at = x === undefined || y === undefined ? undefined : yield* toScreenPoint(x, y);
          return yield* platform.scroll({
            x: at?.x,
            y: at?.y,
            dx: clamp(dx, MAX_SCROLL_CLICKS),
            dy: clamp(dy, MAX_SCROLL_CLICKS),
          });
        }),
      });
    }),
    launchApp: Effect.fn("BeastModeService.launchApp")(function* (caller, { app, intent }) {
      return yield* perform({
        caller,
        tool: "launch",
        args: { app: truncate(app, 200) },
        intent: looksLikeElevation(app) ? "elevate" : intent,
        summary: `Launch ${truncate(app, 80)}`,
        allowedTarget: app,
        run: app.trim() === "" ? Effect.fail(failure("invalid_argument")) : platform.launch(app),
      });
    }),
  });
});

export const layer = Layer.effect(BeastModeService, make);
