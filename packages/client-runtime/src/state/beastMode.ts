import { WS_METHODS } from "@ocean/contracts";
import { Atom } from "effect/reactivity";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
  createEnvironmentRpcSubscriptionAtomFamily,
} from "./runtime.ts";

export function createBeastModeEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  /** The server pushes every change, so nothing polls. */
  const live = createEnvironmentRpcSubscriptionAtomFamily(runtime, {
    label: "environment-data:beast-mode:live",
    tag: WS_METHODS.beastModeSubscribe,
  });
  return {
    live,
    audit: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:beast-mode:audit",
      tag: WS_METHODS.beastModeGetAudit,
      staleTimeMs: 0,
      // A new action is the only thing that adds a row.
      refreshTrigger: ({ environmentId }) =>
        Atom.make((get) => {
          const state = get(live({ environmentId, input: {} }));
          return state._tag === "Success" ? state.value.lastAction?.id : undefined;
        }),
    }),
    /**
     * The screen after each agent action. It runs only while a view reads it, and drops the frame
     * the moment the last view goes, so a hidden tab never makes the server capture.
     */
    liveFrame: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:beast-mode:live-frame",
      tag: WS_METHODS.beastModeLiveFrame,
      staleTimeMs: 0,
      idleTtlMs: 0,
      refreshTrigger: ({ environmentId }) =>
        Atom.make((get) => {
          const state = get(live({ environmentId, input: {} }));
          return state._tag === "Success"
            ? `${state.value.enabled}:${state.value.lastAction?.id ?? ""}`
            : undefined;
        }),
    }),
    enable: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:beast-mode:enable",
      tag: WS_METHODS.beastModeEnable,
    }),
    stop: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:beast-mode:stop",
      tag: WS_METHODS.beastModeStop,
    }),
    answerApproval: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:beast-mode:answer-approval",
      tag: WS_METHODS.beastModeAnswerApproval,
    }),
    /** The generic settings write; it can change the list but never turn Beast Mode on. */
    updateAllowedApps: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:beast-mode:allowed-apps",
      tag: WS_METHODS.serverUpdateSettings,
    }),
  };
}
