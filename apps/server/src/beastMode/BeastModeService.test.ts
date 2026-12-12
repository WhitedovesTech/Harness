import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import {
  BeastModeIntent,
  ThreadId,
  type BeastModeButton,
  type BeastModeState,
} from "@ocean/contracts";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";

import * as ServerConfig from "../config.ts";
import * as ServerSettings from "../serverSettings.ts";
import { makeAuditLog } from "./BeastModeAuditLog.ts";
import { BeastModePlatform, normalizeChord, type PcWindow } from "./BeastModePlatform.ts";
import * as BeastModeService from "./BeastModeService.ts";

const caller = { threadId: ThreadId.make("thread-beast-mode") };

const notepad: PcWindow = { id: "42", app: "notepad", title: "Untitled - Notepad" };

interface Desktop {
  readonly calls: Array<string>;
  foreground: PcWindow | null;
  windows: ReadonlyArray<PcWindow>;
  /** Fires when `click` starts, then holds the click until it is interrupted. */
  readonly clickStarted: Deferred.Deferred<void>;
  holdClicks: boolean;
  readonly captureStarted: Deferred.Deferred<void>;
  holdCapture: boolean;
}

/** A platform that records what it was asked and never touches the real screen, mouse or keyboard. */
const makeDesktop = Effect.fn("makeDesktop")(function* () {
  const desktop: Desktop = {
    calls: [],
    foreground: notepad,
    windows: [notepad],
    clickStarted: yield* Deferred.make<void>(),
    holdClicks: false,
    captureStarted: yield* Deferred.make<void>(),
    holdCapture: false,
  };
  const note = (call: string) => Effect.sync(() => void desktop.calls.push(call));
  const platform = BeastModePlatform.of({
    name: "test",
    supported: true,
    screenshot: note("screenshot").pipe(
      Effect.andThen(
        Effect.suspend(() =>
          desktop.holdCapture
            ? Deferred.succeed(desktop.captureStarted, undefined).pipe(Effect.andThen(Effect.never))
            : Effect.void,
        ),
      ),
      Effect.as({
        pngBase64: "AAAA",
        imageWidth: 1000,
        imageHeight: 500,
        screenX: -1920,
        screenY: 0,
        screenWidth: 2000,
        screenHeight: 1000,
      }),
    ),
    windows: Effect.sync(() => desktop.windows),
    foreground: Effect.sync(() => desktop.foreground),
    focus: Effect.fn("focus")(function* (target: string) {
      yield* note(`focus ${target}`);
      return notepad;
    }),
    click: Effect.fn("click")(function* (input: {
      readonly x: number;
      readonly y: number;
      readonly button: BeastModeButton;
      readonly double: boolean;
    }) {
      yield* note(`click ${input.x},${input.y} ${input.button}`);
      if (desktop.holdClicks) {
        yield* Deferred.succeed(desktop.clickStarted, undefined);
        return yield* Effect.never;
      }
    }),
    type: Effect.fn("type")(function* (text: string) {
      yield* note(`type ${text}`);
    }),
    keys: Effect.fn("keys")(function* (chord: ReadonlyArray<string>) {
      yield* note(`keys ${chord.join("+")}`);
    }),
    scroll: Effect.fn("scroll")(function* (input: { readonly dy: number }) {
      yield* note(`scroll ${input.dy}`);
    }),
    launch: Effect.fn("launch")(function* (app: string) {
      yield* note(`launch ${app}`);
    }),
  });
  return { desktop, platform };
});

const infrastructure = Layer.mergeAll(
  NodeServices.layer,
  NodeCrypto.layer,
  ServerConfig.layerTest(process.cwd(), { prefix: "ocean-beast-mode-" }).pipe(
    Layer.provide(NodeServices.layer),
  ),
);

const withService = <A, E>(
  settings: Parameters<typeof ServerSettings.layerTest>[0],
  body: (
    service: BeastModeService.BeastModeService["Service"],
    desktop: Desktop,
  ) => Effect.Effect<A, E, FileSystem.FileSystem | Path.Path | ServerConfig.ServerConfig>,
  /** A restart leaves it off; tests that act first turn it on, as the user would. */
  options: { readonly enableFromSettings?: boolean } = {},
) =>
  Effect.gen(function* () {
    const { desktop, platform } = yield* makeDesktop();
    const layer = BeastModeService.layer.pipe(
      Layer.provide(Layer.succeed(BeastModePlatform, platform)),
      Layer.provide(ServerSettings.layerTest(settings)),
      Layer.provideMerge(infrastructure),
    );
    return yield* Effect.gen(function* () {
      const service = yield* BeastModeService.BeastModeService;
      if (options.enableFromSettings !== false && settings?.beastMode?.enabled === true) {
        yield* service.enable;
      }
      return yield* body(service, desktop);
    }).pipe(Effect.provide(layer));
  });

const enabled = { beastMode: { enabled: true } };

const untilPending = (service: BeastModeService.BeastModeService["Service"]) =>
  service.getState.pipe(
    Effect.repeat({ until: (state) => state.pendingApprovals.length > 0 }),
    Effect.map((state) => state.pendingApprovals),
  );

const readAuditFile = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const config = yield* ServerConfig.ServerConfig;
  return yield* fileSystem.readFileString(path.join(config.stateDir, "beast-mode", "audit.jsonl"));
});

describe("BeastModeService", () => {
  it.effect("rejects every action while Beast Mode is off and never touches the desktop", () =>
    withService({}, (service, desktop) =>
      Effect.gen(function* () {
        const shot = yield* Effect.flip(service.screenshot(caller));
        assert.equal(shot.reason, "disabled");
        const click = yield* Effect.flip(
          service.click(caller, { x: 1, y: 1, button: "left", double: false, intent: "navigate" }),
        );
        assert.equal(click.reason, "disabled");
        assert.deepEqual(desktop.calls, []);
        assert.isFalse((yield* service.getState).enabled);

        const audit = yield* service.readAudit();
        assert.deepEqual(
          audit.entries.map((entry) => [entry.tool, entry.result]),
          [
            ["click", "rejected"],
            ["screenshot", "rejected"],
          ],
        );
      }),
    ),
  );

  it.effect("a live frame never captures while off, and is not an audited action when on", () =>
    withService({ beastMode: { enabled: true } }, (service, desktop) =>
      Effect.gen(function* () {
        yield* service.stop;
        assert.isNull(yield* service.liveFrame);
        assert.deepEqual(desktop.calls, []);

        yield* service.enable;
        const frame = yield* service.liveFrame;
        assert.equal(frame?.pngBase64, "AAAA");
        assert.equal(frame?.imageWidth, 1000);
        assert.deepEqual(desktop.calls, ["screenshot"]);

        const clicked = yield* Effect.flip(
          service.click(caller, { x: 1, y: 1, button: "left", double: false, intent: "navigate" }),
        );
        assert.equal(clicked.reason, "invalid_argument");
        assert.deepEqual(
          (yield* service.readAudit()).entries.map((entry) => entry.tool),
          ["click"],
        );

        desktop.holdCapture = true;
        const capture = yield* service.liveFrame.pipe(Effect.forkChild);
        yield* Deferred.await(desktop.captureStarted);
        yield* service.stop;
        assert.isNull(yield* Fiber.join(capture));
      }),
    ),
  );

  it.effect("enable turns it on, saves when, and maps screenshot pixels to screen pixels", () =>
    withService({}, (service, desktop) =>
      Effect.gen(function* () {
        const state = yield* service.enable;
        assert.isTrue(state.enabled);
        assert.isNotNull(state.enabledAt);

        const early = yield* Effect.flip(
          service.click(caller, {
            x: 10,
            y: 10,
            button: "left",
            double: false,
            intent: "navigate",
          }),
        );
        assert.equal(early.reason, "invalid_argument");

        yield* service.screenshot(caller);
        yield* service.click(caller, {
          x: 100,
          y: 50,
          button: "right",
          double: false,
          intent: "navigate",
        });
        assert.deepEqual(desktop.calls, ["screenshot", "click -1720,100 right"]);

        const outside = yield* Effect.flip(
          service.click(caller, { x: 5000, y: 5, button: "left", double: false, intent: "edit" }),
        );
        assert.equal(outside.reason, "invalid_argument");
      }),
    ),
  );

  it.effect("keeps typed text out of the audit log and reduces single keys", () =>
    withService(enabled, (service, desktop) =>
      Effect.gen(function* () {
        yield* service.typeText(caller, { text: "hunter2-correct-horse", intent: "edit" });
        yield* service.pressKeys(caller, { keys: "p", intent: "edit" });
        yield* service.pressKeys(caller, { keys: "Ctrl+S", intent: "edit" });
        assert.deepEqual(desktop.calls, ["type hunter2-correct-horse", "keys p", "keys ctrl+s"]);

        const entries = (yield* service.readAudit()).entries.toReversed();
        assert.deepEqual(entries[0]?.args, { length: 21 });
        assert.deepEqual(entries[1]?.args, { keys: "[character]" });
        assert.deepEqual(entries[2]?.args, { keys: "ctrl+s" });
        assert.equal(entries[0]?.threadId, caller.threadId);

        const file = yield* readAuditFile;
        assert.notInclude(file, "hunter2");
        assert.equal(file.trim().split("\n").length, 3);
      }),
    ),
  );

  it.effect("stop cancels an action in flight and rejects new ones until enabled again", () =>
    withService({}, (service, desktop) =>
      Effect.gen(function* () {
        yield* service.enable;
        yield* service.screenshot(caller);
        desktop.holdClicks = true;
        const running = yield* service
          .click(caller, { x: 10, y: 10, button: "left", double: false, intent: "navigate" })
          .pipe(Effect.forkChild);
        yield* Deferred.await(desktop.clickStarted);

        const stopped = yield* service.stop;
        assert.isFalse(stopped.enabled);

        const exit = yield* Fiber.await(running);
        assert.isTrue(Exit.isFailure(exit));
        const error = yield* Effect.flip(Fiber.join(running));
        assert.equal(error.reason, "cancelled");

        const after = yield* Effect.flip(service.listWindows(caller));
        assert.equal(after.reason, "disabled");
        assert.isFalse(yield* service.isActive);

        yield* service.enable;
        desktop.holdClicks = false;
        assert.deepEqual(yield* service.listWindows(caller), [notepad]);

        const results = (yield* service.readAudit()).entries.map((entry) => entry.result);
        assert.deepEqual(results, ["ok", "rejected", "cancelled", "ok"]);
      }),
    ),
  );

  describe("approvals", () => {
    it.effect.each(["delete", "pay", "send", "system", "elevate"] as const)(
      "%s waits for the user and runs once approved",
      (intent) =>
        withService(enabled, (service, desktop) =>
          Effect.gen(function* () {
            yield* service.screenshot(caller);
            const running = yield* service
              .click(caller, { x: 20, y: 10, button: "left", double: false, intent })
              .pipe(Effect.forkChild);
            const [request] = yield* untilPending(service);
            assert.equal(request?.intent, intent);
            assert.equal(request?.tool, "click");
            assert.equal(request?.threadId, caller.threadId);
            assert.include(request?.summary ?? "", "notepad");
            assert.deepEqual(desktop.calls, ["screenshot"]);

            yield* service.answerApproval({ id: request!.id, decision: "approve" });
            yield* Fiber.join(running);
            assert.deepEqual(desktop.calls, ["screenshot", "click -1880,20 left"]);
            assert.deepEqual((yield* service.getState).pendingApprovals, []);

            const [entry] = (yield* service.readAudit()).entries;
            assert.equal(entry?.approval, "approved");
            assert.equal(entry?.result, "ok");
            assert.equal(entry?.intent, intent);
          }),
        ),
    );

    it.effect("a declined request never reaches the desktop", () =>
      withService(enabled, (service, desktop) =>
        Effect.gen(function* () {
          const running = yield* service
            .typeText(caller, { text: "send this", intent: "send" })
            .pipe(Effect.forkChild);
          const [request] = yield* untilPending(service);
          assert.notInclude(request?.summary ?? "", "send this");
          yield* service.answerApproval({ id: request!.id, decision: "deny" });
          const error = yield* Effect.flip(Fiber.join(running));
          assert.equal(error.reason, "approval_denied");
          assert.deepEqual(desktop.calls, []);

          const [entry] = (yield* service.readAudit()).entries;
          assert.equal(entry?.result, "denied");
          assert.equal(entry?.approval, "denied");
          const stale = yield* Effect.flip(
            service.answerApproval({ id: request!.id, decision: "approve" }),
          );
          assert.equal(stale.reason, "not_found");
        }),
      ),
    );

    it.effect("navigate, edit and other run without asking", () =>
      withService(enabled, (service, desktop) =>
        Effect.gen(function* () {
          for (const intent of ["navigate", "edit", "other"] as const) {
            yield* service.pressKeys(caller, { keys: "enter", intent });
          }
          assert.equal(desktop.calls.length, 3);
          const approvals = (yield* service.readAudit()).entries.map((entry) => entry.approval);
          assert.deepEqual(approvals, ["not_required", "not_required", "not_required"]);
        }),
      ),
    );

    it.effect("every intent is either free or asks", () => {
      assert.deepEqual(
        BeastModeIntent.literals.filter((intent) => !BeastModeService.requiresApproval(intent)),
        ["navigate", "edit", "other"],
      );
      return Effect.void;
    });

    it.effect("launching as administrator asks whatever intent the agent declares", () =>
      withService(enabled, (service, desktop) =>
        Effect.gen(function* () {
          const running = yield* service
            .launchApp(caller, { app: "powershell -Verb RunAs", intent: "navigate" })
            .pipe(Effect.forkChild);
          const [request] = yield* untilPending(service);
          assert.equal(request?.intent, "elevate");
          assert.deepEqual(desktop.calls, []);
          yield* service.answerApproval({ id: request!.id, decision: "approve" });
          yield* Fiber.join(running);
          assert.deepEqual(desktop.calls, ["launch powershell -Verb RunAs"]);
        }),
      ),
    );

    it.effect("stop closes a request that is still waiting", () =>
      withService(enabled, (service, desktop) =>
        Effect.gen(function* () {
          const running = yield* service
            .launchApp(caller, { app: "notepad", intent: "system" })
            .pipe(Effect.forkChild);
          yield* untilPending(service);
          yield* service.stop;
          const error = yield* Effect.flip(Fiber.join(running));
          assert.equal(error.reason, "cancelled");
          assert.deepEqual((yield* service.getState).pendingApprovals, []);
          assert.deepEqual(desktop.calls, []);
        }),
      ),
    );
  });

  describe("allowed apps", () => {
    const limited = { beastMode: { enabled: true, allowedApps: ["notepad"] } };

    it.effect("launch and focus are limited to the list", () =>
      withService(limited, (service, desktop) =>
        Effect.gen(function* () {
          const blocked = yield* Effect.flip(
            service.launchApp(caller, { app: "chrome", intent: "navigate" }),
          );
          assert.equal(blocked.reason, "app_not_allowed");
          yield* service.launchApp(caller, {
            app: "C:\\Windows\\System32\\Notepad.exe",
            intent: "navigate",
          });
          assert.deepEqual(desktop.calls, ["launch C:\\Windows\\System32\\Notepad.exe"]);

          desktop.windows = [notepad, { id: "7", app: "chrome", title: "Bank" }];
          const refused = yield* Effect.flip(service.focusWindow(caller, { target: "bank" }));
          assert.equal(refused.reason, "app_not_allowed");
          const missing = yield* Effect.flip(service.focusWindow(caller, { target: "missing" }));
          assert.equal(missing.reason, "app_not_allowed");
          assert.notInclude(desktop.calls.join("\n"), "focus");
          yield* service.focusWindow(caller, { target: "Untitled" });
          assert.include(desktop.calls.join("\n"), "focus 42");
        }),
      ),
    );

    it.effect("an approved input is rejected if the foreground window changes", () =>
      withService(limited, (service, desktop) =>
        Effect.gen(function* () {
          const running = yield* service
            .typeText(caller, { text: "sample", intent: "send" })
            .pipe(Effect.forkChild);
          const [request] = yield* untilPending(service);
          desktop.foreground = { ...notepad, id: "43" };
          yield* service.answerApproval({ id: request!.id, decision: "approve" });
          const error = yield* Effect.flip(Fiber.join(running));
          assert.equal(error.reason, "app_not_allowed");
          assert.deepEqual(desktop.calls, []);
        }),
      ),
    );

    it.effect("input goes only to an allowed foreground window", () =>
      withService(limited, (service, desktop) =>
        Effect.gen(function* () {
          desktop.foreground = { id: "7", app: "chrome", title: "Bank" };
          const blocked = yield* Effect.flip(
            service.typeText(caller, { text: "x", intent: "edit" }),
          );
          assert.equal(blocked.reason, "app_not_allowed");
          desktop.foreground = null;
          const unknown = yield* Effect.flip(
            service.pressKeys(caller, { keys: "enter", intent: "edit" }),
          );
          assert.equal(unknown.reason, "app_not_allowed");
          assert.deepEqual(desktop.calls, []);

          desktop.foreground = notepad;
          yield* service.typeText(caller, { text: "x", intent: "edit" });
          assert.deepEqual(desktop.calls, ["type x"]);
        }),
      ),
    );
  });

  it.effect("enable fails where the desktop cannot be driven", () =>
    Effect.gen(function* () {
      const { platform } = yield* makeDesktop();
      const layer = BeastModeService.layer.pipe(
        Layer.provide(Layer.succeed(BeastModePlatform, { ...platform, supported: false })),
        Layer.provide(ServerSettings.layerTest()),
        Layer.provideMerge(infrastructure),
      );
      const error = yield* BeastModeService.BeastModeService.pipe(
        Effect.flatMap((service) => Effect.flip(service.enable)),
        Effect.provide(layer),
      );
      assert.equal(error.reason, "unsupported_platform");
    }),
  );
});

describe("restart", () => {
  it.effect("starts off even when it was saved as on", () =>
    withService(
      enabled,
      (service, desktop) =>
        Effect.gen(function* () {
          assert.isFalse((yield* service.getState).enabled);
          assert.isFalse(yield* service.isActive);
          const error = yield* Effect.flip(service.screenshot(caller));
          assert.equal(error.reason, "disabled");
          assert.deepEqual(desktop.calls, []);

          assert.isTrue((yield* service.enable).enabled);
          assert.isTrue(yield* service.isActive);
        }),
      { enableFromSettings: false },
    ),
  );
});

describe("subscribe", () => {
  it.effect("sends the state first, then every change", () =>
    withService({}, (service, desktop) =>
      Effect.gen(function* () {
        const seen = yield* Queue.unbounded<BeastModeState>();
        yield* service.subscribe.pipe(
          Stream.runForEach((next) => Queue.offer(seen, next)),
          Effect.forkChild,
        );

        const first = yield* Queue.take(seen);
        assert.isFalse(first.enabled);
        assert.isNull(first.lastAction);

        yield* service.enable;
        assert.isTrue((yield* Queue.take(seen)).enabled);

        const running = yield* service
          .launchApp(caller, { app: "notepad", intent: "system" })
          .pipe(Effect.forkChild);
        const asked = yield* Queue.take(seen);
        assert.equal(asked.pendingApprovals.length, 1);
        assert.equal(asked.pendingApprovals[0]?.intent, "system");

        yield* service.answerApproval({ id: asked.pendingApprovals[0]!.id, decision: "approve" });
        yield* Fiber.join(running);
        const answered = yield* Queue.take(seen);
        assert.deepEqual(answered.pendingApprovals, []);
        const done = yield* Queue.take(seen);
        assert.equal(done.lastAction?.tool, "launch");
        assert.equal(done.lastAction?.result, "ok");
        assert.deepEqual(desktop.calls, ["launch notepad"]);

        yield* service.stop;
        const stopped = yield* Queue.take(seen);
        assert.isFalse(stopped.enabled);
      }),
    ),
  );

  it.effect("never carries typed text", () =>
    withService(enabled, (service) =>
      Effect.gen(function* () {
        const seen = yield* Queue.unbounded<BeastModeState>();
        yield* service.subscribe.pipe(
          Stream.runForEach((next) => Queue.offer(seen, next)),
          Effect.forkChild,
        );
        yield* Queue.take(seen);
        yield* service.typeText(caller, { text: "hunter2-secret", intent: "edit" });
        const done = yield* Queue.take(seen);
        assert.deepEqual(done.lastAction?.args, { length: 14 });
        assert.notInclude(JSON.stringify(done), "hunter2");
      }),
    ),
  );
});

describe("withoutBeastModeEnable", () => {
  it("lets the generic settings write change allowed apps but never turn it on", () => {
    assert.deepEqual(
      BeastModeService.withoutBeastModeEnable({
        beastMode: { enabled: true, enabledAt: "2026-01-01T00:00:00.000Z", allowedApps: ["a"] },
      }),
      { beastMode: { allowedApps: ["a"] } },
    );
    assert.deepEqual(BeastModeService.withoutBeastModeEnable({ worktreesDirectory: "x" }), {
      worktreesDirectory: "x",
    });
  });
});

describe("audit log", () => {
  it.effect("keeps the newest entries and survives a restart", () =>
    Effect.gen(function* () {
      const entry = (n: number) => ({
        id: `entry-${n}`,
        at: "2026-01-01T00:00:00.000Z",
        threadId: null,
        tool: "windows" as const,
        args: {},
        approval: "not_required" as const,
        result: "ok" as const,
      });
      const log = yield* makeAuditLog(3);
      for (let n = 1; n <= 7; n++) yield* log.append(entry(n));
      const recent = yield* log.recent(10);
      assert.deepEqual(
        recent.entries.map((item) => item.id),
        ["entry-7", "entry-6", "entry-5"],
      );
      assert.equal(recent.total, 3);

      const reopened = yield* makeAuditLog(3);
      assert.deepEqual(
        (yield* reopened.recent(1)).entries.map((item) => item.id),
        ["entry-7"],
      );
    }).pipe(Effect.provide(infrastructure)),
  );
});

describe("normalizeChord", () => {
  it("orders modifiers first and understands common names", () => {
    assert.deepEqual(normalizeChord("Ctrl + Shift + T"), ["ctrl", "shift", "t"]);
    assert.deepEqual(normalizeChord("t+control"), ["ctrl", "t"]);
    assert.deepEqual(normalizeChord("Enter"), ["enter"]);
    assert.deepEqual(normalizeChord("cmd+Return"), ["win", "enter"]);
    assert.deepEqual(normalizeChord("+"), ["+"]);
  });

  it("refuses an empty chord or one with two keys", () => {
    assert.isUndefined(normalizeChord(""));
    assert.isUndefined(normalizeChord("a+b"));
    assert.isUndefined(normalizeChord("ctrl+"));
  });
});
