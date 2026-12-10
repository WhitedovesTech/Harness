import { BeastModeError } from "@ocean/contracts";
import * as HostProcess from "@ocean/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { BeastModePlatform, unsupported } from "./BeastModePlatform.ts";
import * as UnixPlatform from "./UnixPlatform.ts";
import * as WindowsPlatform from "./WindowsPlatform.ts";

const layerUnsupported = (platform: string) => {
  const refuse = Effect.fail<BeastModeError>(unsupported(platform));
  const refuseWith = Effect.fn("BeastModePlatform.unsupported")(function* () {
    return yield* refuse;
  });
  return Layer.succeed(
    BeastModePlatform,
    BeastModePlatform.of({
      name: platform,
      supported: false,
      screenshot: refuse,
      windows: refuse,
      foreground: refuse,
      focus: refuseWith,
      click: refuseWith,
      type: refuseWith,
      keys: refuseWith,
      scroll: refuseWith,
      launch: refuseWith,
    }),
  );
};

/** The desktop driver for the OS this server runs on. */
export const layer = Layer.unwrap(
  Effect.gen(function* () {
    const platform = yield* HostProcess.Platform;
    if (platform === "win32") return WindowsPlatform.layer;
    if (platform === "darwin" || platform === "linux") return UnixPlatform.layer(platform);
    return layerUnsupported(platform);
  }),
);
