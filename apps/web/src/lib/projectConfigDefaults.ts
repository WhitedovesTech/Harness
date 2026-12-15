import {
  PROJECT_CONFIG_FILE_NAME,
  type EnvironmentId,
  type ProjectReadFileResult,
  type ProjectConfig,
} from "@ocean/contracts";
import { parseProjectConfig } from "@ocean/shared/projectConfig";
import { executeAtomQuery } from "@ocean/client-runtime/state/runtime";
import { AsyncResult } from "effect/reactivity";

import {
  getProjectFileQueryAtom,
  resolveProjectFileQueryData,
} from "~/components/files/projectFilesQueryState";
import { appAtomRegistry } from "~/rpc/atomRegistry";

function toProjectConfig(
  environmentId: EnvironmentId,
  workspaceRoot: string,
  result: ProjectReadFileResult | null,
): ProjectConfig | null {
  const data = resolveProjectFileQueryData(
    environmentId,
    workspaceRoot,
    PROJECT_CONFIG_FILE_NAME,
    result,
  );
  if (data === null || data.exists === false || data.truncated) return null;
  return parseProjectConfig(data.contents);
}

export async function readProjectConfig(
  environmentId: EnvironmentId,
  workspaceRoot: string,
  signal?: AbortSignal,
): Promise<ProjectConfig | null> {
  const result = await executeAtomQuery(
    appAtomRegistry,
    getProjectFileQueryAtom(environmentId, workspaceRoot, PROJECT_CONFIG_FILE_NAME),
    { reportDefect: false, reportFailure: false, signal },
  );
  return toProjectConfig(
    environmentId,
    workspaceRoot,
    result._tag === "Success" ? result.value : null,
  );
}

/** The project's ocean.json from an earlier read, or `undefined` when none has loaded yet. */
export function peekProjectConfig(
  environmentId: EnvironmentId,
  workspaceRoot: string,
): ProjectConfig | null | undefined {
  const result = appAtomRegistry.get(
    getProjectFileQueryAtom(environmentId, workspaceRoot, PROJECT_CONFIG_FILE_NAME),
  );
  return AsyncResult.isSuccess(result)
    ? toProjectConfig(environmentId, workspaceRoot, result.value)
    : undefined;
}
