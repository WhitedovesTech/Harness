import { scopedThreadKey } from "@ocean/client-runtime/environment";
import { EnvironmentId, ThreadId, type ScopedThreadRef } from "@ocean/contracts";

import type { RightPanelSurface } from "../rightPanelStore";

/** Where a tab shows: in the right panel, in a small window above other apps, or a normal window. */
export type PopoutMode = "floating" | "side" | "window";

/** The tabs a pop-out can show. The rest need the whole chat around them. */
const POPOUT_KINDS = ["preview", "terminal", "notebook", "files", "beast-mode"] as const;
export type PopoutKind = (typeof POPOUT_KINDS)[number];

export interface PopoutTarget {
  readonly kind: PopoutKind;
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly surfaceId: string;
  /** The preview session or terminal the tab shows. */
  readonly resourceId: string | null;
  readonly terminalIds: ReadonlyArray<string>;
  readonly activeTerminalId: string | null;
  readonly path: string | null;
}

export function popoutKindOf(surface: RightPanelSurface): PopoutKind | null {
  switch (surface.kind) {
    case "preview":
      return "preview";
    case "terminal":
      return "terminal";
    case "notebook":
      return "notebook";
    case "files":
    case "file":
      return "files";
    case "beast-mode-live":
      return "beast-mode";
    default:
      return null;
  }
}

export function popoutTargetOf(
  threadRef: ScopedThreadRef,
  surface: RightPanelSurface,
): PopoutTarget | null {
  const kind = popoutKindOf(surface);
  if (kind === null) return null;
  return {
    kind,
    environmentId: threadRef.environmentId,
    threadId: threadRef.threadId,
    surfaceId: surface.id,
    resourceId:
      surface.kind === "preview" || surface.kind === "terminal" ? surface.resourceId : null,
    terminalIds: surface.kind === "terminal" ? surface.terminalIds : [],
    activeTerminalId: surface.kind === "terminal" ? surface.activeTerminalId : null,
    path: surface.kind === "file" ? surface.relativePath : null,
  };
}

/** One tab of one thread, as the main window tracks it. */
export const popoutKey = (threadRef: ScopedThreadRef, surfaceId: string) =>
  `${scopedThreadKey(threadRef)}\u0000${surfaceId}`;

/** The window route. The window loads the same app, so it signs in and connects as this one did. */
export function popoutPath(target: PopoutTarget): string {
  const search = new URLSearchParams({
    env: target.environmentId,
    thread: target.threadId,
    surface: target.surfaceId,
  });
  if (target.resourceId !== null) search.set("resource", target.resourceId);
  if (target.terminalIds.length > 0) search.set("terminals", target.terminalIds.join(","));
  if (target.activeTerminalId !== null) search.set("active", target.activeTerminalId);
  if (target.path !== null) search.set("path", target.path);
  return `/popout/${target.kind}?${search.toString()}`;
}

function isPopoutKind(value: string): value is PopoutKind {
  return (POPOUT_KINDS as ReadonlyArray<string>).includes(value);
}

/** The inverse of `popoutPath`; null when the address is not one this app wrote. */
export function parsePopoutTarget(
  kind: string,
  search: Readonly<Record<string, unknown>>,
): PopoutTarget | null {
  if (!isPopoutKind(kind)) return null;
  const text = (key: string) => {
    const value = search[key];
    return typeof value === "string" && value.length > 0 ? value : null;
  };
  const environmentId = text("env");
  const threadId = text("thread");
  const surfaceId = text("surface");
  if (environmentId === null || threadId === null || surfaceId === null) return null;
  return {
    kind,
    environmentId: EnvironmentId.make(environmentId),
    threadId: ThreadId.make(threadId),
    surfaceId,
    resourceId: text("resource"),
    terminalIds: text("terminals")?.split(",") ?? [],
    activeTerminalId: text("active"),
    path: text("path"),
  };
}

/** A window name the shell accepts: lowercase letters, digits and dashes after `popout-`. */
export function popoutLabel(kind: PopoutKind, taken: ReadonlySet<string>): string {
  const base = `popout-${kind}`;
  if (!taken.has(base)) return base;
  for (let n = 2; n < 10; n += 1) {
    if (!taken.has(`${base}-${n}`)) return `${base}-${n}`;
  }
  return `${base}-${taken.size + 1}`;
}

export interface PopoutCapabilities {
  readonly desktop: boolean;
  /** The Document Picture-in-Picture window, which the browser allows one of at a time. */
  readonly pictureInPicture: boolean;
}

/** What a request can become here: Floating needs desktop or Picture-in-Picture, else it is a window. */
export function effectivePopoutMode(
  requested: Exclude<PopoutMode, "side">,
  capabilities: PopoutCapabilities,
): Exclude<PopoutMode, "side"> {
  if (requested === "floating" && !capabilities.desktop && !capabilities.pictureInPicture) {
    return "window";
  }
  return requested;
}

export interface PopoutGeometry {
  readonly width: number;
  readonly height: number;
  readonly left?: number;
  readonly top?: number;
}

export const POPOUT_SIZES: Record<Exclude<PopoutMode, "side">, PopoutGeometry> = {
  floating: { width: 420, height: 300 },
  window: { width: 960, height: 680 },
};

const geometryKey = (kind: PopoutKind) => `ocean:popout-geometry:${kind}`;

export function readPopoutGeometry(kind: PopoutKind): PopoutGeometry | null {
  try {
    const parsed: unknown = JSON.parse(window.localStorage.getItem(geometryKey(kind)) ?? "null");
    if (typeof parsed !== "object" || parsed === null) return null;
    const { width, height, left, top } = parsed as Record<string, unknown>;
    if (typeof width !== "number" || typeof height !== "number") return null;
    if (width < 200 || height < 120 || width > 8000 || height > 8000) return null;
    return {
      width,
      height,
      ...(typeof left === "number" ? { left } : {}),
      ...(typeof top === "number" ? { top } : {}),
    };
  } catch {
    return null;
  }
}

export function writePopoutGeometry(kind: PopoutKind, geometry: PopoutGeometry): void {
  try {
    window.localStorage.setItem(geometryKey(kind), JSON.stringify(geometry));
  } catch {
    // Remembering where the window sat is a convenience.
  }
}
