import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { describe, expect, it } from "@effect/vitest";
import { vi } from "vite-plus/test";

vi.mock("electron", () => ({}));

import * as ElectronPowerMonitor from "../../electron/ElectronPowerMonitor.ts";
import * as ElectronWindow from "../../electron/ElectronWindow.ts";
import { SYSTEM_RESUME_CHANNEL } from "../channels.ts";
import { installSystemPowerWakeups } from "./power.ts";

describe("installSystemPowerWakeups", () => {
  it.effect("broadcasts system resume events to desktop windows until scope closes", () =>
    Effect.gen(function* () {
      const sent: Array<{ readonly channel: string; readonly args: readonly unknown[] }> = [];
      let registeredListener: (() => void) | undefined;
      let removed = false;

      yield* Effect.scoped(
        Effect.gen(function* () {
          yield* installSystemPowerWakeups();
          expect(registeredListener).toBeDefined();
          registeredListener?.();
          yield* Effect.yieldNow;
          expect(sent).toEqual([{ channel: SYSTEM_RESUME_CHANNEL, args: [] }]);
        }),
      ).pipe(
        Effect.provide(
          Layer.mergeAll(
            Layer.mock(ElectronPowerMonitor.ElectronPowerMonitor, {
              onSimpleEvent: (eventName, listener) => {
                expect(eventName).toBe("resume");
                registeredListener = listener;
                return Effect.acquireRelease(Effect.void, () =>
                  Effect.sync(() => {
                    removed = true;
                  }),
                );
              },
            }),
            Layer.mock(ElectronWindow.ElectronWindow, {
              sendAll: (channel, ...args) =>
                Effect.sync(() => {
                  sent.push({ channel, args });
                }),
            }),
          ),
        ),
      );

      expect(removed).toBe(true);
    }),
  );
});
