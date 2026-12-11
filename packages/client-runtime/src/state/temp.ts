import { WS_METHODS } from "@ocean/contracts";
import * as Effect from "effect/Effect";
import { Atom } from "effect/reactivity";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import { createEnvironmentRpcCommand, createEnvironmentRpcQueryAtomFamily } from "./runtime.ts";

export function createTempEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  const list = createEnvironmentRpcQueryAtomFamily(runtime, {
    label: "environment-data:temp:list",
    tag: WS_METHODS.tempList,
    staleTimeMs: 0,
  });
  const refresh = (environmentId: Parameters<typeof list>[0]["environmentId"]) =>
    list({ environmentId, input: {} });
  return {
    list,
    keep: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:temp:keep",
      tag: WS_METHODS.tempKeep,
      onSettled: (target, registry) =>
        Effect.sync(() => registry.refresh(refresh(target.environmentId))),
    }),
    remove: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:temp:remove",
      tag: WS_METHODS.tempRemove,
      onSettled: (target, registry) =>
        Effect.sync(() => registry.refresh(refresh(target.environmentId))),
    }),
  };
}
