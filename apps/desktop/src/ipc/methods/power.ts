import * as Effect from "effect/Effect";

import * as ElectronPowerMonitor from "../../electron/ElectronPowerMonitor.ts";
import * as ElectronWindow from "../../electron/ElectronWindow.ts";
import { SYSTEM_RESUME_CHANNEL } from "../channels.ts";

export const installSystemPowerWakeups = Effect.fn("desktop.ipc.installSystemPowerWakeups")(
  function* () {
    const powerMonitor = yield* ElectronPowerMonitor.ElectronPowerMonitor;
    const windows = yield* ElectronWindow.ElectronWindow;
    const runFork = Effect.runForkWith(yield* Effect.context<never>());
    const broadcastResume = () => {
      runFork(windows.sendAll(SYSTEM_RESUME_CHANNEL));
    };
    yield* powerMonitor.onSimpleEvent("resume", broadcastResume);
  },
);
