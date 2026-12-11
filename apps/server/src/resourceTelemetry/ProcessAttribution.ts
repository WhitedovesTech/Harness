import type { SpawnedProcessAttribution } from "@ocean/provider-core/server/processAttribution";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

export type { SpawnedProcessAttribution };

/**
 * Live pid-to-thread roots recorded at provider spawn. Registration is synchronous because
 * spawn callbacks (the Claude SDK) cannot run effects; the map is only read when a telemetry
 * snapshot is built, and entries are removed on process exit by the returned unregister.
 */
export class ProcessAttribution extends Context.Service<
  ProcessAttribution,
  {
    readonly register: (input: SpawnedProcessAttribution) => () => void;
    readonly snapshot: Effect.Effect<readonly SpawnedProcessAttribution[]>;
  }
>()("ocean/resourceTelemetry/ProcessAttribution") {}

const make = Effect.fn("ProcessAttribution.make")(function* () {
  const byPid = new Map<number, SpawnedProcessAttribution>();
  return ProcessAttribution.of({
    register: (input) => {
      if (!Number.isSafeInteger(input.pid) || input.pid <= 1) return () => {};
      if (byPid.has(input.pid)) return () => {};
      byPid.set(input.pid, input);
      return () => {
        if (byPid.get(input.pid) === input) byPid.delete(input.pid);
      };
    },
    snapshot: Effect.sync(() => [...byPid.values()]),
  });
});

export const layer = Layer.effect(ProcessAttribution, make());
