import type { EnvironmentId } from "@ocean/contracts";
import { Atom } from "effect/reactivity";

import { serverEnvironment } from "~/state/server";

/**
 * Whether this environment has a vault the user may change: the server advertises it, and the
 * session holds the scope its commands need. A guest or limited session never sees the button.
 */
export const canUseVaultAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.make(
    (get) =>
      get(serverEnvironment.configValueAtom(environmentId))?.vault === true &&
      get(serverEnvironment.setVaultSecret.permissionAtom(environmentId)),
  ).pipe(Atom.withLabel(`vault:available:${environmentId}`)),
);
