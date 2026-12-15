import { scopedProjectKey } from "@ocean/client-runtime/environment";
import { useEffect, useEffectEvent } from "react";

import {
  LAST_USED_PROJECT_STORAGE_KEY,
  lastUsedProjectKeySchema,
  useHandleNewThread,
} from "../../hooks/useHandleNewThread";
import { useLocalStorage } from "../../hooks/useLocalStorage";

export function SnapShotCoordinator() {
  const { activeDraftThread, activeThread } = useHandleNewThread();
  const [lastUsedProjectKey, setLastUsedProjectKey] = useLocalStorage(
    LAST_USED_PROJECT_STORAGE_KEY,
    null,
    lastUsedProjectKeySchema,
  );
  const currentProject = activeThread ?? activeDraftThread;
  const currentProjectKey = currentProject
    ? scopedProjectKey({
        environmentId: currentProject.environmentId,
        projectId: currentProject.projectId,
      })
    : null;
  const rememberProject = useEffectEvent((projectKey: string) => {
    if (projectKey !== lastUsedProjectKey) setLastUsedProjectKey(projectKey);
  });
  // oxlint-disable-next-line ocean/no-unreasoned-state-sync -- Persist route changes without overwriting project choices from other tabs.
  useEffect(() => {
    if (currentProjectKey) rememberProject(currentProjectKey);
  }, [currentProjectKey]);

  return null;
}
