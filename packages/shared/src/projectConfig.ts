import * as Exit from "effect/Exit";
import * as Schema from "effect/Schema";

import { ProjectConfig } from "@ocean/contracts";

import { fromLenientJson } from "./schemaJson.ts";

export const ProjectConfigFromJson = fromLenientJson(ProjectConfig);

const decodeProjectConfig = Schema.decodeExit(ProjectConfigFromJson);

export function parseProjectConfig(contents: string): ProjectConfig | null {
  const decoded = decodeProjectConfig(contents);
  return Exit.isSuccess(decoded) ? decoded.value : null;
}
