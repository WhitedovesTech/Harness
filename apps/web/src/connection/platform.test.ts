import { PRIMARY_LOCAL_ENVIRONMENT_ID } from "@ocean/contracts";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Stream from "effect/Stream";
import { afterEach, vi } from "vite-plus/test";
import {
  ConnectionBlockedError,
  ConnectionTransientError,
  Wakeups,
} from "@ocean/client-runtime/connection";

import {
  canRetainCachedPlatformRegistrationAfterRefreshFailure,
  canReuseCachedPlatformRegistration,
  layerWakeups,
  isRejectedBootstrapCredentialError,
  isRejectedSecondaryBootstrap,
  nextRejectedSecondaryBootstrap,
  primaryRegistrationToRetainAfterTopologyRead,
  secondaryRegistrationsToRetainAfterTopologyRead,
} from "./platform.ts";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("desktop-local bearer cache", () => {
  const registration = {} as never;

  it("retains only unexpired secondaries after a topology read failure", () => {
    const valid = {
      expiresAtEpochMs: 20_000,
      signature: "valid-secondary",
      registration,
      refreshAtEpochMs: 15_000,
    };
    const previous = new Map([
      ["valid-secondary", valid],
      [
        "expired-secondary",
        {
          expiresAtEpochMs: 10_000,
          signature: "expired-secondary",
          registration,
          refreshAtEpochMs: 5_000,
        },
      ],
    ]);

    expect(
      secondaryRegistrationsToRetainAfterTopologyRead(
        previous,
        { _tag: "Failure", cause: new Error("IPC unavailable") },
        10_000,
      ),
    ).toEqual(new Map([["valid-secondary", valid]]));
  });

  it("treats a successful empty topology as authoritative removal", () => {
    const previous = new Map([
      [
        "secondary",
        {
          expiresAtEpochMs: 20_000,
          signature: "secondary",
          registration,
          refreshAtEpochMs: 15_000,
        },
      ],
    ]);

    expect(
      secondaryRegistrationsToRetainAfterTopologyRead(
        previous,
        { _tag: "Success", bootstraps: [] },
        10_000,
      ),
    ).toEqual(new Map());
  });
});

describe("rejected desktop-local bootstrap tokens", () => {
  it("retries at once when the token or endpoint changes", () => {
    const rejected = nextRejectedSecondaryBootstrap(undefined, "http://a|ws://a|old-token", 0);

    expect(isRejectedSecondaryBootstrap(rejected, "http://a|ws://a|new-token", 1)).toBe(false);
    expect(isRejectedSecondaryBootstrap(rejected, "http://b|ws://b|old-token", 1)).toBe(false);
    expect(isRejectedSecondaryBootstrap(undefined, "http://a|ws://a|old-token", 1)).toBe(false);
    expect(nextRejectedSecondaryBootstrap(rejected, "http://a|ws://a|new-token", 1).delayMs).toBe(
      60_000,
    );
  });

  // regression: #16273 a rejected desktop-local credential was retried every poll
  it("treats only authentication rejections as a dead credential", () => {
    expect(
      isRejectedBootstrapCredentialError(
        new ConnectionBlockedError({ reason: "authentication", detail: "invalid" }),
      ),
    ).toBe(true);
    expect(
      isRejectedBootstrapCredentialError(
        new ConnectionTransientError({ reason: "endpoint-unavailable", detail: "booting" }),
      ),
    ).toBe(false);
  });
});

describe("desktop-local bearer cache across token changes", () => {
  it("keeps a live bearer when only the bootstrap token rotates", () => {
    const cached = {
      signature: "http://a|ws://a",
      registration: {} as never,
      expiresAtEpochMs: 20_000,
      refreshAtEpochMs: 15_000,
    };

    expect(canReuseCachedPlatformRegistration(cached, "http://a|ws://a", 10_000)).toBe(true);
    expect(
      canRetainCachedPlatformRegistrationAfterRefreshFailure(cached, "http://a|ws://a", 16_000),
    ).toBe(true);
    expect(canReuseCachedPlatformRegistration(cached, "http://b|ws://b", 10_000)).toBe(false);
  });
});

describe("primary topology cache", () => {
  const registration = {} as never;
  const cached = {
    signature: "primary|http://127.0.0.1:3773/|ws://127.0.0.1:3773/",
    registration,
  };
  const previous = new Map([[PRIMARY_LOCAL_ENVIRONMENT_ID, cached]]);

  it("retains the cached primary after a transient topology read failure", () => {
    expect(
      primaryRegistrationToRetainAfterTopologyRead(previous, {
        _tag: "Failure",
        cause: new Error("IPC unavailable"),
      }),
    ).toBe(cached);
  });
});

describe("web wakeups", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  function createFakeEventTarget() {
    const listeners = new Map<string, Set<(event: unknown) => void>>();
    return {
      addEventListener(type: string, listener: (event: unknown) => void) {
        let set = listeners.get(type);
        if (!set) {
          set = new Set();
          listeners.set(type, set);
        }
        set.add(listener);
      },
      removeEventListener(type: string, listener: (event: unknown) => void) {
        listeners.get(type)?.delete(listener);
      },
      dispatch(type: string, event: unknown = {}) {
        for (const listener of listeners.get(type) ?? []) {
          listener(event);
        }
      },
    };
  }

  it.effect(
    "emits application-active-long on page resume/pageshow and visible sleep jumps, plus network-changed on online while already online",
    () =>
      Effect.gen(function* () {
        const baseTimeMs = 1_767_225_600_000;
        vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"], now: baseTimeMs });
        const winTarget = createFakeEventTarget();
        const docTarget = createFakeEventTarget();
        let online = true;
        let resolveReady!: () => void;
        const subscribed = new Promise<void>((resolve) => {
          resolveReady = resolve;
        });
        const expectedRegistrations = new Set([
          "doc:resume",
          "doc:visibilitychange",
          "win:online",
          "win:pageshow",
        ]);
        const markRegistered = (key: string) => {
          expectedRegistrations.delete(key);
          if (expectedRegistrations.size === 0) {
            resolveReady();
          }
        };

        vi.stubGlobal("navigator", {
          get onLine() {
            return online;
          },
        });
        vi.stubGlobal("document", {
          visibilityState: "visible",
          addEventListener: (type: string, listener: (event: unknown) => void) => {
            docTarget.addEventListener(type, listener);
            markRegistered(`doc:${type}`);
          },
          removeEventListener: docTarget.removeEventListener,
        });
        vi.stubGlobal("window", {
          addEventListener: (type: string, listener: (event: unknown) => void) => {
            winTarget.addEventListener(type, listener);
            markRegistered(`win:${type}`);
          },
          removeEventListener: winTarget.removeEventListener,
        });

        const wakeups = yield* Wakeups.ConnectionWakeups.pipe(Effect.provide(layerWakeups));
        const collected: Wakeups.ConnectionWakeup[] = [];
        const collector = yield* wakeups.changes.pipe(
          Stream.take(5),
          Stream.runForEach((wakeup) =>
            Effect.sync(() => {
              collected.push(wakeup);
            }),
          ),
          Effect.forkChild,
        );
        yield* Effect.promise(() => subscribed);

        docTarget.dispatch("resume");
        winTarget.dispatch("pageshow", { persisted: true });
        // Already online -> fires network-changed; offline -> online does not double-fire.
        winTarget.dispatch("online");
        online = false;
        winTarget.dispatch("offline");
        online = true;
        winTarget.dispatch("online");

        // Advance wall clock by 25s in one jump to simulate OS sleep while tab stayed visible.
        vi.setSystemTime(baseTimeMs + 25_000);
        vi.advanceTimersByTime(5_000);
        docTarget.dispatch("visibilitychange");

        yield* Fiber.join(collector);
        expect(collected.toSorted()).toEqual([
          "application-active",
          "application-active-long",
          "application-active-long",
          "application-active-long",
          "network-changed",
        ]);
      }),
  );
});
