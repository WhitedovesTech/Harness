import type { EnvironmentId } from "@ocean/contracts";

/** Only the bundled primary shares a filesystem with the browser; other servers can't be referenced by path. */
export function folderDropTarget(input: {
  localEnvironmentDisabled: boolean;
  environmentId: EnvironmentId;
  primaryEnvironmentId: EnvironmentId | null;
}): "local" | "remote" {
  return !input.localEnvironmentDisabled &&
    input.primaryEnvironmentId !== null &&
    input.environmentId === input.primaryEnvironmentId
    ? "local"
    : "remote";
}
