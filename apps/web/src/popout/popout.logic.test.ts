import { scopeThreadRef } from "@ocean/client-runtime/environment";
import { EnvironmentId, ThreadId } from "@ocean/contracts";
import { describe, expect, it } from "vite-plus/test";

import type { RightPanelSurface } from "../rightPanelStore";
import {
  effectivePopoutMode,
  parsePopoutTarget,
  popoutKey,
  popoutKindOf,
  popoutLabel,
  popoutPath,
  popoutTargetOf,
} from "./popout.logic";

const threadRef = scopeThreadRef(EnvironmentId.make("env-1"), ThreadId.make("thread-1"));

const terminal: RightPanelSurface = {
  id: "terminal:t2",
  kind: "terminal",
  resourceId: "res-1",
  terminalIds: ["t1", "t2"],
  activeTerminalId: "t2",
};

const searchOf = (path: string) =>
  Object.fromEntries(new URL(path, "http://app.invalid").searchParams);

describe("popoutKindOf", () => {
  it("offers the tabs that stand alone and none that need the chat around them", () => {
    expect(popoutKindOf({ id: "browser:a", kind: "preview", resourceId: "a" })).toBe("preview");
    expect(popoutKindOf(terminal)).toBe("terminal");
    expect(popoutKindOf({ id: "notebook", kind: "notebook" })).toBe("notebook");
    expect(popoutKindOf({ id: "files", kind: "files" })).toBe("files");
    expect(popoutKindOf({ id: "beast-mode-live", kind: "beast-mode-live" })).toBe("beast-mode");
    expect(popoutKindOf({ id: "diff", kind: "diff" })).toBeNull();
    expect(popoutKindOf({ id: "workflow", kind: "workflow" })).toBeNull();
  });
});

describe("popout address", () => {
  it("round-trips a terminal tab through its route", () => {
    const target = popoutTargetOf(threadRef, terminal)!;
    const path = popoutPath(target);
    expect(path.startsWith("/popout/terminal?")).toBe(true);
    expect(parsePopoutTarget("terminal", searchOf(path))).toEqual(target);
  });

  it("round-trips an open file and a tab with no resource", () => {
    const file = popoutTargetOf(threadRef, {
      id: "file:src/a b.ts",
      kind: "file",
      relativePath: "src/a b.ts",
      revealLine: null,
      revealRequestId: 0,
    })!;
    expect(parsePopoutTarget("files", searchOf(popoutPath(file)))).toEqual(file);
    expect(file.path).toBe("src/a b.ts");

    const live = popoutTargetOf(threadRef, { id: "beast-mode-live", kind: "beast-mode-live" })!;
    expect(live.resourceId).toBeNull();
    expect(parsePopoutTarget("beast-mode", searchOf(popoutPath(live)))).toEqual(live);
  });

  it("refuses an address this app did not write", () => {
    expect(parsePopoutTarget("nope", { env: "e", thread: "t", surface: "s" })).toBeNull();
    expect(parsePopoutTarget("notebook", { env: "e", thread: "t" })).toBeNull();
    expect(parsePopoutTarget("notebook", {})).toBeNull();
  });
});

describe("popoutLabel", () => {
  it("names a window after its tab and numbers a second one, using only what the shell accepts", () => {
    expect(popoutLabel("preview", new Set())).toBe("popout-preview");
    expect(popoutLabel("preview", new Set(["popout-preview"]))).toBe("popout-preview-2");
    expect(popoutLabel("beast-mode", new Set())).toMatch(/^popout-[a-z0-9-]+$/);
  });
});

describe("effectivePopoutMode", () => {
  it("floats on desktop and where the browser has picture-in-picture, else opens a window", () => {
    expect(effectivePopoutMode("floating", { desktop: true, pictureInPicture: false })).toBe(
      "floating",
    );
    expect(effectivePopoutMode("floating", { desktop: false, pictureInPicture: true })).toBe(
      "floating",
    );
    expect(effectivePopoutMode("floating", { desktop: false, pictureInPicture: false })).toBe(
      "window",
    );
    expect(effectivePopoutMode("window", { desktop: true, pictureInPicture: true })).toBe("window");
  });
});

it("keys a tab by thread and surface", () => {
  expect(popoutKey(threadRef, "notebook")).not.toBe(popoutKey(threadRef, "files"));
});
