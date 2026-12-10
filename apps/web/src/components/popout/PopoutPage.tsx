import { scopeProjectRef, scopeThreadRef } from "@ocean/client-runtime/environment";
import type { ProjectId, ScopedThreadRef } from "@ocean/contracts";
import { msg, useGT, useMessages } from "gt-react";
import { PanelRight } from "lucide-react";
import { lazy, Suspense, useEffect, useState } from "react";
import { useAtomValue } from "@effect/atom-react";

import { Button } from "~/components/ui/button";
import { isTauri } from "~/env";
import { focusTerminal } from "~/lib/terminalFocus";
import { type PopoutKind, type PopoutTarget, writePopoutGeometry } from "~/popout/popout.logic";
import { useProject, useQuietThreadShell } from "~/state/entities";
import { primaryServerKeybindingsAtom, serverEnvironment } from "~/state/server";
import { invokeTauriPopout, tauriWindowLabel } from "~/tauriWindow";

import { BeastModeLivePanel } from "../beastMode/BeastModeLivePanel";
import { ProjectNotebookPanel } from "../notebook/ProjectNotebookPanel";
import { PersistentThreadTerminalPanel } from "../PersistentThreadTerminals";

const PreviewPanel = lazy(() =>
  import("../preview/PreviewPanel").then((module) => ({ default: module.PreviewPanel })),
);
const FilePreviewPanel = lazy(() => import("../files/FilePreviewPanel"));

const KIND_TITLES = {
  preview: msg("Browser"),
  terminal: msg("Terminal"),
  notebook: msg("Notebook"),
  files: msg("Files"),
  "beast-mode": msg("Beast Mode live"),
} as const satisfies Record<PopoutKind, unknown>;

/** Closing the window is the way back, so this only asks the window to close. */
function closeThisWindow() {
  if (isTauri()) {
    const label = tauriWindowLabel();
    if (label !== null) void invokeTauriPopout("popout_close", { label })?.catch(() => {});
    return;
  }
  // A picture-in-picture window holds this page in a frame; the window itself is the parent.
  (window.parent === window ? window : window.parent).close();
}

/** A browser window remembers its size and place for the next time; the desktop shell does its own. */
function useRememberedGeometry(kind: PopoutKind) {
  // oxlint-disable-next-line ocean/no-unreasoned-state-sync -- records this window's size and position in storage as the user moves and resizes it
  useEffect(() => {
    if (isTauri()) return;
    const host = window.parent;
    let pending = 0;
    const save = () => {
      try {
        writePopoutGeometry(kind, {
          width: host.innerWidth,
          height: host.innerHeight,
          left: host.screenX,
          top: host.screenY,
        });
      } catch {
        // A cross-origin parent has no size to read.
      }
    };
    const schedule = () => {
      window.clearTimeout(pending);
      pending = window.setTimeout(save, 300);
    };
    host.addEventListener("resize", schedule);
    window.addEventListener("pagehide", save);
    return () => {
      window.clearTimeout(pending);
      host.removeEventListener("resize", schedule);
      window.removeEventListener("pagehide", save);
    };
  }, [kind]);
}

/**
 * One tab on its own: the page a pop-out window loads. The Beast Mode banner and approvals come
 * from the app root, so they show here as in the main window.
 */
export function PopoutPage({ target }: { readonly target: PopoutTarget }) {
  const gt = useGT();
  const messages = useMessages();
  useRememberedGeometry(target.kind);
  const threadRef = scopeThreadRef(target.environmentId, target.threadId);
  return (
    <div
      className="flex h-dvh min-h-0 flex-col bg-background text-foreground"
      data-testid="popout-page"
    >
      <header className="flex h-8 shrink-0 items-center justify-between gap-2 border-b border-border/70 px-2">
        <h1 className="min-w-0 truncate text-xs font-medium text-muted-foreground">
          {messages(KIND_TITLES[target.kind])}
        </h1>
        <Button size="xs" variant="ghost" onClick={closeThisWindow}>
          <PanelRight aria-hidden />
          {gt("Return to side")}
        </Button>
      </header>
      <div className="flex min-h-0 flex-1 flex-col">
        <PopoutSurface target={target} threadRef={threadRef} />
      </div>
    </div>
  );
}

function PopoutNotice({ children }: { readonly children: string }) {
  return (
    <div className="flex min-h-0 flex-1 items-center justify-center p-6 text-center">
      <p className="max-w-sm text-sm text-muted-foreground">{children}</p>
    </div>
  );
}

function PopoutSurface(props: {
  readonly target: PopoutTarget;
  readonly threadRef: ScopedThreadRef;
}) {
  const { target, threadRef } = props;
  switch (target.kind) {
    case "beast-mode":
      return <BeastModeLivePanel environmentId={target.environmentId} visible />;
    case "preview":
      return (
        <Suspense fallback={null}>
          <PreviewPanel mode="embedded" threadRef={threadRef} tabId={target.resourceId} visible />
        </Suspense>
      );
    case "terminal":
    case "notebook":
    case "files":
      return <ProjectSurface target={target} threadRef={threadRef} />;
  }
}

/** The tabs that belong to the thread's project wait for the thread to load. */
function ProjectSurface(props: {
  readonly target: PopoutTarget;
  readonly threadRef: ScopedThreadRef;
}) {
  const { target, threadRef } = props;
  const gt = useGT();
  const thread = useQuietThreadShell(threadRef);
  const project = useProject(
    thread === null ? null : scopeProjectRef(thread.environmentId, thread.projectId),
  );
  if (thread === null || project === null) {
    return <PopoutNotice>{gt("Loading…")}</PopoutNotice>;
  }
  const workspaceRoot = thread.worktreePath ?? project.workspaceRoot;
  switch (target.kind) {
    case "notebook":
      return (
        <ProjectNotebookPanel
          environmentId={target.environmentId}
          projectId={project.id as ProjectId}
        />
      );
    case "terminal":
      return <PopoutTerminal key={target.surfaceId} target={target} threadRef={threadRef} />;
    default:
      return (
        <PopoutFiles
          target={target}
          threadRef={threadRef}
          projectId={project.id as ProjectId}
          projectName={project.title}
          workspaceRoot={workspaceRoot}
        />
      );
  }
}

function PopoutTerminal(props: {
  readonly target: PopoutTarget;
  readonly threadRef: ScopedThreadRef;
}) {
  const { target, threadRef } = props;
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const [selectedTerminalId, setSelectedTerminalId] = useState(target.activeTerminalId);
  const activeTerminalId =
    selectedTerminalId !== null && target.terminalIds.includes(selectedTerminalId)
      ? selectedTerminalId
      : target.terminalIds[0];
  if (target.resourceId === null || activeTerminalId === undefined) return null;
  return (
    <PersistentThreadTerminalPanel
      visible
      threadRef={threadRef}
      surface={{
        id: `terminal:${target.resourceId}`,
        kind: "terminal",
        resourceId: target.resourceId,
        terminalIds: [...target.terminalIds],
        activeTerminalId,
      }}
      launchContext={null}
      keybindings={keybindings}
      onActiveTerminalChange={(terminalId) => {
        setSelectedTerminalId(terminalId);
        focusTerminal(threadRef, terminalId);
      }}
    />
  );
}

function PopoutFiles(props: {
  readonly target: PopoutTarget;
  readonly threadRef: ScopedThreadRef;
  readonly projectId: ProjectId;
  readonly projectName: string;
  readonly workspaceRoot: string;
}) {
  const { target, threadRef } = props;
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const availableEditors =
    useAtomValue(serverEnvironment.configValueAtom(target.environmentId))?.availableEditors ?? [];
  // Browsing here moves in this window; the main window's tab keeps the file it had.
  const [place, setPlace] = useState<{ path: string | null; trail: string | undefined }>({
    path: target.path,
    trail: undefined,
  });
  return (
    <Suspense fallback={null}>
      <FilePreviewPanel
        environmentId={target.environmentId}
        cwd={props.workspaceRoot}
        projectName={props.projectName}
        projectId={props.projectId}
        threadRef={threadRef}
        composerDraftTarget={threadRef}
        keybindings={keybindings}
        availableEditors={availableEditors}
        openInShortcutEnabled
        relativePath={place.path}
        revealLine={null}
        revealRequestId={0}
        onOpenFile={(path) => setPlace({ path, trail: undefined })}
        onNavigateFolder={(path, trail) =>
          setPlace({ path: path === "" ? null : path, trail: trail === path ? undefined : trail })
        }
        folderTrail={place.trail}
        onPendingChange={noop}
        selectedFilePending={false}
        workspaceMutationId={null}
      />
    </Suspense>
  );
}

const noop = () => {};
