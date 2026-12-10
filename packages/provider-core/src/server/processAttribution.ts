import type { ProviderInstanceId, ThreadId } from "@ocean/contracts";
import * as Context from "effect/Context";

/** A provider process root spawned for one Ocean thread, recorded synchronously at spawn. */
export interface SpawnedProcessAttribution {
  readonly pid: number;
  readonly threadId: ThreadId;
  readonly providerInstanceId?: ProviderInstanceId;
}

/**
 * Records spawned provider roots for the System view's pid-to-thread attribution. The server
 * provides the recording implementation; the default is a no-op so adapters and tests outside
 * the server runtime need no wiring. `record` returns the unregister function for process exit.
 */
export const SpawnedProcessRecorder = Context.Reference<{
  readonly record: (input: SpawnedProcessAttribution) => () => void;
}>("ocean/process/SpawnedProcessRecorder", {
  defaultValue: () => ({ record: () => () => {} }),
});
