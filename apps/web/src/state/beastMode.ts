import { createBeastModeEnvironmentAtoms } from "@ocean/client-runtime/state/beastMode";

import { connectionAtomRuntime } from "../connection/runtime";

export const beastModeEnvironment = createBeastModeEnvironmentAtoms(connectionAtomRuntime);
