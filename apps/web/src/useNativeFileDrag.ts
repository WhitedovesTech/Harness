import type { EnvironmentId } from "@ocean/contracts";
import type { DragEvent } from "react";

// Native file drag needs the desktop bridge, which no runtime provides any more.
export function nativeFileDragProps(
  _environmentId: EnvironmentId | null | undefined,
  _resolvePath: () => string | Promise<string>,
) {
  return {
    draggable: undefined,
    onDragStart: (_event: DragEvent<HTMLElement>) => {},
  };
}
