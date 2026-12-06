import { useAtomValue } from "@effect/atom-react";
import type { ScopedProjectRef } from "@ocean/contracts";

import { useEnvironmentServerConfig, useProject } from "../../state/entities";
import { serverEnvironment } from "../../state/server";

/**
 * Whether a project offers its Vault: the server advertises it, the session may change secrets
 * there, and the project is a real one (the scratch workspace has none). Mirrors the web gate.
 */
export function useCanUseVault(ref: ScopedProjectRef | null): boolean {
  const environmentId = ref?.environmentId ?? null;
  const permitted = useAtomValue(serverEnvironment.setVaultSecret.permissionAtom(environmentId));
  const config = useEnvironmentServerConfig(environmentId);
  const project = useProject(ref);
  return permitted && config?.vault === true && project !== null && project.isScratch !== true;
}
