import { createTempEnvironmentAtoms } from "@ocean/client-runtime/state/temp";

import { connectionAtomRuntime } from "../connection/runtime";

export const tempEnvironment = createTempEnvironmentAtoms(connectionAtomRuntime);
