import {
  PROJECT_CONFIG_FILE_NAME,
  type EnvironmentId,
  type ProjectConfig,
  type ProjectConfigScript,
} from "@ocean/contracts";
import { parseProjectConfig } from "@ocean/shared/projectConfig";

import { useProjectFileQuery } from "~/components/files/projectFilesQueryState";

const NO_SCRIPTS: ReadonlyArray<ProjectConfigScript> = [];

export interface ProjectConfigState {
  status: "loading" | "missing" | "invalid" | "valid";
  file: ProjectConfig | null;
  scripts: ReadonlyArray<ProjectConfigScript>;
  refresh: () => void;
}

export function useProjectConfigState(
  environmentId: EnvironmentId,
  cwd: string | null,
): ProjectConfigState {
  const query = useProjectFileQuery(
    environmentId,
    cwd ?? "",
    PROJECT_CONFIG_FILE_NAME,
    cwd !== null,
  );
  const contents = query.data && !query.data.truncated ? query.data.contents : null;
  const isPending = query.isPending;
  const refresh = query.refresh;
  if (contents === null) {
    return {
      status: isPending ? "loading" : "missing",
      file: null,
      scripts: NO_SCRIPTS,
      refresh,
    } as const;
  }
  const file = parseProjectConfig(contents);
  if (file === null) {
    return { status: "invalid", file: null, scripts: NO_SCRIPTS, refresh } as const;
  }
  return { status: "valid", file, scripts: file.scripts ?? NO_SCRIPTS, refresh } as const;
}
