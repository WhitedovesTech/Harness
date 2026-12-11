import { useAtomValue } from "@effect/atom-react";
import { AsyncResult } from "effect/reactivity";
import { msg } from "gt-react";
import { errorDisplayMessage, thrownErrorMessage } from "@ocean/client-runtime/errors";
import { m } from "~/i18n/messages";
import type { ToolCallDiffTarget } from "../../diffPanelStore";
import type { EnvironmentProject } from "@ocean/client-runtime/state/shell";
import type { ThreadPreviewState } from "../../previewStateStore";
import { formatFilePathForClipboard } from "@ocean/client-runtime/media-actions";
import { resolvePathLinkTarget } from "@ocean/shared/fileLinks";
import { useStableCallback } from "../../hooks/useStableCallback";
import {
  type ScopedThreadRef,
  type PreviewSessionSnapshot,
  type AppState,
  type PanelControlAction,
  type PanelControlTab,
} from "@ocean/contracts";
import { useRouter } from "@tanstack/react-router";
import { getThemeSnapshot, setAppearanceMode } from "../../hooks/useTheme";
import { useSidebarQuickFilterStore } from "../../sidebarQuickFilterStore";
import { dispatchMenuAction } from "../../shortcuts/dispatcher";
import { scopeThreadRef } from "@ocean/client-runtime/environment";
import { sideThreadComposer, sideThreadKindOf } from "@ocean/client-runtime/side-thread";
import { readThreadShell } from "../../state/entities";
import { scopedThreadKey } from "@ocean/client-runtime/environment";
import { useEffect } from "react";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@ocean/client-runtime/state/runtime";
import { useDiffPanelStore } from "../../diffPanelStore";
import { type ThreadPanelPresentation } from "../../rightPanelLayout";
import {
  selectThreadPanelOpen,
  selectThreadRightPanelState,
  type RightPanelSurface,
  useRightPanelStore,
} from "../../rightPanelStore";
import { requestWorkspaceContentFocus, requestWorkspaceFocus } from "../../lib/workspaceFocus";
import { setActivePreviewTab } from "../../previewStateStore";
import { isBrowserSettingsReadError } from "../../browser/openFileInPreview";
import { addBrowserSurface } from "../preview/addBrowserSurface";
import { focusActivePanelTerminal, focusTerminal } from "../../lib/terminalFocus";
import { subscribePreviewAction } from "../preview/previewActionBus";
import { floatDeviceSurface } from "../preview/agentOpenedPreviews";
import { browserMiniPlayerSource, usePreviewMiniPlayerStore } from "../../previewMiniPlayerStore";
import type { threadPullRequestPanelTarget } from "../pullRequest/pullRequestDetail.logic";
import type { useDeviceState } from "../../state/device";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { openDeviceSetupDialog } from "./ChatOverlayHosts";
import { previewEnvironment } from "../../state/preview";
import { useAtomCommand } from "../../state/use-atom-command";
import { subscribeAtomChanges } from "../../rpc/atomRegistry";
import type { ChatShortcutCommands } from "./useChatShortcuts";
interface RightPanelActionsInput {
  readonly activeThreadRef: ScopedThreadRef | null;
  readonly activeProject: EnvironmentProject | null;
  readonly activeRightPanelSurface: RightPanelSurface | null;
  readonly activePreviewState: ThreadPreviewState;
  readonly deviceState: ReturnType<typeof useDeviceState>["state"];
  readonly deviceStateLoaded: boolean;
  readonly pullRequestPanelTarget: ReturnType<typeof threadPullRequestPanelTarget> | null;
  readonly threadPanelPresentation: ThreadPanelPresentation;
  readonly isServerThread: boolean;
  /** A side chat pane; the main view already answers preview bus actions. */
  readonly embedded: boolean;
  /** The thread has a diff to show: a Git folder, or turns that changed tracked repositories. */
  readonly diffAvailable: boolean;
  readonly browserAvailable: boolean;
  readonly canOperatePreview: boolean;
  readonly diffOpen: boolean;
  readonly previewPanelOpen: boolean;
  readonly rightPanelOpen: boolean;
  readonly canMaximizeRightPanel: boolean;
  readonly rightPanelMaximized: boolean;
  readonly supportsPullRequests: boolean;
  readonly pullRequestsSurfaceAvailable: boolean;
  readonly gitCwd: string | null;
  readonly activeProjectCwd: string | null;
  readonly onDiffPanelOpen: (() => void) | undefined;
  readonly closeRightPanelSurface: (surface: RightPanelSurface) => void;
  readonly addTerminalSurface: () => void;
  readonly panelControlAvailable: boolean;
  readonly focusComposer: (() => void) | undefined;
}

/**
 * Opening, closing, and arranging the right panel's surfaces: browser, diff, files, pull
 * requests, device, and terminal tabs.
 */
export function useRightPanelActions(input: RightPanelActionsInput) {
  const {
    closeRightPanelSurface,
    activeThreadRef,
    activeProject,
    activeRightPanelSurface,
    activePreviewState,
    deviceState,
    deviceStateLoaded,
    pullRequestPanelTarget,
    threadPanelPresentation,
    isServerThread,
    embedded,
    diffAvailable,
    browserAvailable,
    canOperatePreview,
    diffOpen,
    previewPanelOpen,
    rightPanelOpen,
    canMaximizeRightPanel,
    rightPanelMaximized,
    supportsPullRequests,
    pullRequestsSurfaceAvailable,
    gitCwd,
    activeProjectCwd,
    onDiffPanelOpen,
  } = input;

  const router = useRouter();
  const openPreview = useAtomCommand(previewEnvironment.open, { reportFailure: false });
  const respondToPanelControl = useAtomCommand(previewEnvironment.respondToPanelControl, {
    reportFailure: false,
  });
  const canRespondToPanelControl = useAtomValue(
    previewEnvironment.respondToPanelControl.permissionAtom(activeThreadRef?.environmentId ?? null),
  );
  const onToggleDiff = () => {
    if (!isServerThread) {
      return;
    }
    if (!diffOpen) {
      onDiffPanelOpen?.();
    }
    if (activeThreadRef) {
      useRightPanelStore.getState().toggle(activeThreadRef, "diff");
    }
  };
  const onToggleDiffStable = useStableCallback(onToggleDiff);
  const createBrowserSurface = (profileId?: string, duplicateFrom?: PreviewSessionSnapshot) => {
    if (!activeThreadRef || !canOperatePreview) return;
    void addBrowserSurface({
      threadRef: activeThreadRef,
      openPreview,
      ...(profileId === undefined ? {} : { profileId }),
      ...(duplicateFrom === undefined ? {} : { duplicateFrom }),
    }).then((result) => {
      if (result._tag !== "Failure" || isAtomCommandInterrupted(result)) return;
      const error = squashAtomCommandFailure(result);
      if (isBrowserSettingsReadError(error)) {
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: m(msg("Unable to open browser")),
            description: errorDisplayMessage(error, m) ?? error.message,
          }),
        );
      }
    });
  };
  const duplicateBrowserSurface = (surface: RightPanelSurface) => {
    if (surface.kind !== "preview" || !surface.resourceId) return;
    const snapshot = activePreviewState.sessions[surface.resourceId];
    if (snapshot) createBrowserSurface(undefined, snapshot);
  };
  const duplicateBrowserSurfaceStable = useStableCallback(duplicateBrowserSurface);
  const createBrowserSurfaceStable = useStableCallback(createBrowserSurface);
  const addDiffSurface = () => {
    if (!activeThreadRef || !isServerThread || !diffAvailable) return;
    useDiffPanelStore.getState().selectGitScope(activeThreadRef, "branch");
    useRightPanelStore.getState().open(activeThreadRef, "diff");
    onDiffPanelOpen?.();
  };
  const addDiffSurfaceStable = useStableCallback(addDiffSurface);
  const openChangesFromThreadPanel = () => {
    addDiffSurface();
  };
  const openChangesFromThreadPanelStable = useStableCallback(openChangesFromThreadPanel);
  const addFilesSurface = () => {
    if (!activeThreadRef || !activeProject) return;
    useRightPanelStore.getState().open(activeThreadRef, "files");
  };
  const addFilesSurfaceStable = useStableCallback(addFilesSurface);
  const addNotebookSurface = () => {
    if (!activeThreadRef || !activeProject) return;
    useRightPanelStore.getState().open(activeThreadRef, "notebook");
  };
  const addNotebookSurfaceStable = useStableCallback(addNotebookSurface);
  const toggleNotebook = () => {
    if (!activeThreadRef || !activeProject) return;
    useRightPanelStore.getState().toggle(activeThreadRef, "notebook");
  };
  const addPullRequestsSurface = () => {
    if (!activeThreadRef || !pullRequestsSurfaceAvailable) return;
    useRightPanelStore.getState().open(activeThreadRef, "pull-requests");
  };
  const addPullRequestsSurfaceStable = useStableCallback(addPullRequestsSurface);
  const addDeviceSurface = () => {
    if (!activeThreadRef) return;
    if (!deviceState.onboardingCompleted || deviceState.hostStatus === "disabled") {
      openDeviceSetupDialog(scopedThreadKey(activeThreadRef));
      return;
    }
    useRightPanelStore.getState().open(activeThreadRef, "device");
  };
  const addDeviceSurfaceStable = useStableCallback(addDeviceSurface);
  const openFileSurface = (relativePath: string) => {
    if (!activeThreadRef || !activeProject) return;
    useRightPanelStore.getState().openFile(activeThreadRef, relativePath);
  };
  const openFileSurfaceStable = useStableCallback(openFileSurface);
  const closePreviewPanel = () => {
    if (activeThreadRef) {
      if (activeRightPanelSurface?.kind === "preview" && activeRightPanelSurface.resourceId) {
        usePreviewMiniPlayerStore
          .getState()
          .open(activeThreadRef, browserMiniPlayerSource(activeRightPanelSurface.resourceId));
      } else if (activeRightPanelSurface?.kind === "device" && activeRightPanelSurface.target) {
        floatDeviceSurface(
          activeThreadRef,
          { kind: "device", ...activeRightPanelSurface.target },
          deviceStateLoaded ? deviceState : null,
        );
      }
      useRightPanelStore.getState().setMaximized(activeThreadRef, false);
      useRightPanelStore.getState().close(activeThreadRef);
    }
  };
  const closePreviewPanelStable = useStableCallback(closePreviewPanel);
  const togglePreviewPanel = () => {
    if (!activeThreadRef || !browserAvailable) return;
    if (previewPanelOpen) {
      closePreviewPanel();
      return;
    }
    if (!canOperatePreview) return;
    const activeTabId = activePreviewState.activeTabId;
    if (activeTabId) {
      useRightPanelStore.getState().openBrowser(activeThreadRef, activeTabId);
    } else {
      createBrowserSurface();
    }
  };
  const togglePreviewPanelStable = useStableCallback(togglePreviewPanel);
  const activateRightPanelSurface = (surface: RightPanelSurface) => {
    if (!activeThreadRef) return;
    useRightPanelStore.getState().activateSurface(activeThreadRef, surface.id);
    if (surface.kind === "preview" && surface.resourceId) {
      setActivePreviewTab(activeThreadRef, surface.resourceId);
    }
    if (surface.kind === "terminal") {
      focusTerminal(activeThreadRef, surface.activeTerminalId);
    }
    if (surface.kind === "thread") {
      const kind = sideThreadKindOf(
        readThreadShell(scopeThreadRef(activeThreadRef.environmentId, surface.threadId)),
      );
      // A thread with no composer, or one not known yet, takes focus as any other tab does.
      requestWorkspaceFocus(
        kind !== null && sideThreadComposer(kind) === "composer"
          ? {
              area: "panel",
              selector: `[data-side-chat-pane="${CSS.escape(surface.threadId)}"] [data-workspace-area="composer"] [contenteditable="true"]`,
            }
          : { area: "panel" },
      );
    }
    if (surface.kind === "diff" && !diffOpen) {
      onDiffPanelOpen?.();
    }
  };
  const activateRightPanelSurfaceStable = useStableCallback(activateRightPanelSurface);
  const applyPanelControl = useStableCallback(
    async (command: PanelControlAction): Promise<{ applied: boolean; state?: AppState }> => {
      if (embedded || !activeThreadRef || document.hidden) return { applied: false };
      const panel = useRightPanelStore.getState();
      const state = selectThreadRightPanelState(panel.byThreadKey, activeThreadRef);
      const selectTab = async (tab: PanelControlTab): Promise<boolean> => {
        switch (tab) {
          case "changes":
            if (!isServerThread || !diffAvailable) return false;
            addDiffSurface();
            return true;
          case "files":
            if (!activeProject) return false;
            addFilesSurface();
            return true;
          case "browser": {
            if (!browserAvailable || !canOperatePreview) return false;
            const existing = state.surfaces.find(
              (surface) => surface.kind === "preview" && surface.resourceId,
            );
            if (existing) {
              activateRightPanelSurface(existing);
              return true;
            }
            const result = await addBrowserSurface({ threadRef: activeThreadRef, openPreview });
            return result._tag === "Success";
          }
          case "terminal": {
            const existing = state.surfaces.find((surface) => surface.kind === "terminal");
            if (existing) activateRightPanelSurface(existing);
            else input.addTerminalSurface();
            return selectThreadRightPanelState(
              useRightPanelStore.getState().byThreadKey,
              activeThreadRef,
            ).surfaces.some((surface) => surface.kind === "terminal");
          }
          case "workflow":
            panel.open(activeThreadRef, "workflow");
            return true;
        }
      };
      const openInspector = () => {
        if (!state.isOpen) {
          panel.toggleVisibility(activeThreadRef);
          focusActivePanelTerminal(activeThreadRef);
        }
        return true;
      };
      const closeInspector = () => {
        if (state.isOpen) closePreviewPanel();
        return true;
      };
      const buildAppState = (): AppState => {
        const surface = activeRightPanelSurface;
        const inspectorTab: PanelControlTab | null =
          !state.isOpen || !surface
            ? null
            : surface.kind === "preview"
              ? "browser"
              : surface.kind === "diff"
                ? "changes"
                : surface.kind === "terminal"
                  ? "terminal"
                  : surface.kind === "files"
                    ? "files"
                    : surface.kind === "workflow"
                      ? "workflow"
                      : null;
        const pathname = window.location.pathname;
        return {
          screen: pathname.startsWith("/settings")
            ? "settings"
            : pathname === "/usage"
              ? "usage"
              : "thread",
          openThreadId: activeThreadRef.threadId,
          inspectorOpen: state.isOpen,
          inspectorTab,
          navigatorFilter: useSidebarQuickFilterStore.getState().quickFilter,
          theme: getThemeSnapshot().appearanceMode,
          openDialogs: [...document.querySelectorAll('[role="dialog"][data-open]')].map(
            (element) => element.getAttribute("aria-label") ?? "dialog",
          ),
        };
      };
      switch (command.action) {
        case "app_state":
          return { applied: true, state: buildAppState() };
        case "open":
        case "inspector_open":
          return { applied: openInspector() };
        case "close":
        case "inspector_close":
          return { applied: closeInspector() };
        case "open_thread":
          panel.openThread(activeThreadRef, command.threadId);
          return { applied: true };
        case "focus_composer":
          if (!input.focusComposer) return { applied: false };
          input.focusComposer();
          return { applied: true };
        case "select_tab":
        case "inspector_select_tab":
          return { applied: await selectTab(command.tab) };
        case "open_settings": {
          const section = command.section?.replace(/^\/+/, "").split("/")[0];
          const target =
            section !== undefined && /^[a-z0-9-]+$/i.test(section)
              ? `/settings/${section}`
              : "/settings";
          await router.navigate({ href: target });
          return { applied: true };
        }
        case "open_usage": {
          const tab = command.tab?.replace(/^#+/, "");
          await router.navigate({
            href: tab !== undefined && /^[a-z0-9-]+$/i.test(tab) ? `/usage#${tab}` : "/usage",
          });
          return { applied: true };
        }
        case "set_navigator_filter":
          useSidebarQuickFilterStore.getState().setQuickFilter(command.filter);
          return { applied: true };
        case "toggle_navigator":
          dispatchMenuAction("ocean.toggleNavigator");
          return { applied: true };
        case "set_theme":
          return { applied: setAppearanceMode(command.theme) };
        case "run_command": {
          const name = command.command
            .trim()
            .toLowerCase()
            .replace(/[\s-]+/g, ".");
          if (name.includes("usage")) {
            await router.navigate({ href: "/usage" });
            return { applied: true };
          }
          if (name.includes("setting")) {
            await router.navigate({ href: "/settings" });
            return { applied: true };
          }
          if (name.includes("composer")) {
            if (!input.focusComposer) return { applied: false };
            input.focusComposer();
            return { applied: true };
          }
          if (name.includes("navigator") || name.includes("sidebar")) {
            dispatchMenuAction("ocean.toggleNavigator");
            return { applied: true };
          }
          if (name.includes("panel")) {
            if (!state.isOpen) {
              panel.toggleVisibility(activeThreadRef);
              focusActivePanelTerminal(activeThreadRef);
            }
            return { applied: true };
          }
          if (name.includes("dark")) return { applied: setAppearanceMode("dark") };
          if (name.includes("light")) return { applied: setAppearanceMode("light") };
          if (name.includes("system") && (name.includes("theme") || name.includes("appearance")))
            return { applied: setAppearanceMode("system") };
          return { applied: false };
        }
        case "show_toast":
          toastManager.add(
            stackedThreadToast({
              type: command.tone ?? "info",
              title: command.message,
              data: { threadRef: activeThreadRef },
            }),
          );
          return { applied: true };
      }
    },
  );
  const answerPanelControl = useStableCallback(respondToPanelControl);
  const { panelControlAvailable } = input;
  const panelEnvironmentId = activeThreadRef?.environmentId;
  const panelThreadId = activeThreadRef?.threadId;
  // oxlint-disable-next-line ocean/no-unreasoned-state-sync -- binds agent controls to the visible client viewing this thread
  useEffect(() => {
    if (
      embedded ||
      !panelControlAvailable ||
      !canRespondToPanelControl ||
      !panelEnvironmentId ||
      !panelThreadId
    )
      return;
    const subscription = previewEnvironment.panelControl({
      environmentId: panelEnvironmentId,
      input: { threadId: panelThreadId },
    });
    let lastRequestId: string | undefined;
    const listen = () =>
      subscribeAtomChanges(subscription, (result) => {
        if (!AsyncResult.isSuccess(result)) return;
        const { command, requestId } = result.value;
        if (requestId === lastRequestId) return;
        lastRequestId = requestId;
        void applyPanelControl(command)
          .catch((): { applied: boolean; state?: AppState } => ({ applied: false }))
          .then((result) =>
            answerPanelControl({
              environmentId: panelEnvironmentId,
              input: {
                requestId,
                applied: result.applied,
                ...(result.state === undefined ? {} : { state: result.state }),
              },
            }),
          );
      });
    let unsubscribe: (() => void) | undefined;
    const syncVisibility = () => {
      if (document.hidden) {
        unsubscribe?.();
        unsubscribe = undefined;
      } else {
        if (!unsubscribe) {
          unsubscribe = listen();
        }
      }
    };
    syncVisibility();
    document.addEventListener("visibilitychange", syncVisibility);
    return () => {
      unsubscribe?.();
      document.removeEventListener("visibilitychange", syncVisibility);
    };
  }, [
    answerPanelControl,
    applyPanelControl,
    canRespondToPanelControl,
    embedded,
    panelControlAvailable,
    panelEnvironmentId,
    panelThreadId,
  ]);
  const toggleRightPanel = () => {
    if (!activeThreadRef) return;
    if (rightPanelOpen) {
      closePreviewPanel();
      return;
    }
    useRightPanelStore.getState().toggleVisibility(activeThreadRef);
    focusActivePanelTerminal(activeThreadRef);
  };
  const toggleRightPanelStable = useStableCallback(toggleRightPanel);
  const toggleThreadPanel = () => {
    if (!activeThreadRef) return;
    const store = useRightPanelStore.getState();
    if (threadPanelPresentation === "inline") {
      const open = selectThreadPanelOpen(
        store.threadPanelVisibilityByThreadKey,
        activeThreadRef,
        "inline",
      );
      if (!open) requestWorkspaceFocus({ area: "details" });
      else if (document.activeElement?.closest('[data-workspace-area="details"]'))
        requestWorkspaceContentFocus();
    }
    store.toggleThreadPanel(activeThreadRef, threadPanelPresentation);
  };
  const toggleThreadPanelStable = useStableCallback(toggleThreadPanel);
  const toggleRightPanelMaximized = () => {
    if (!canMaximizeRightPanel || !activeThreadRef) return;
    if (!rightPanelMaximized) requestWorkspaceFocus({ area: "panel" });
    useRightPanelStore.getState().setMaximized(activeThreadRef, !rightPanelMaximized);
  };
  const toggleRightPanelMaximizedStable = useStableCallback(toggleRightPanelMaximized);
  const moveRightPanelSurface = (surfaceId: string, toIndex: number) => {
    if (activeThreadRef)
      useRightPanelStore.getState().moveSurface(activeThreadRef, surfaceId, toIndex);
  };
  const moveRightPanelSurfaceStable = useStableCallback(moveRightPanelSurface);
  const copyRightPanelFilePath = (relativePath: string) => {
    if (typeof window === "undefined" || !navigator.clipboard?.writeText) {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: m(msg("Failed to copy path")),
          description: m(msg("Clipboard API unavailable.")),
        }),
      );
      return;
    }

    const clipboardPath = formatFilePathForClipboard(
      relativePath,
      resolvePathLinkTarget(relativePath, gitCwd ?? activeProjectCwd ?? ""),
    );
    void navigator.clipboard.writeText(clipboardPath).then(undefined, (error) => {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: m(msg("Failed to copy path")),
          description: thrownErrorMessage(error, m) ?? m(msg("An error occurred.")),
        }),
      );
    });
  };
  const copyRightPanelFilePathStable = useStableCallback(copyRightPanelFilePath);
  const addPullRequestSurface = () => {
    if (!supportsPullRequests || activeThreadRef === null || pullRequestPanelTarget === null)
      return;
    useRightPanelStore.getState().openPullRequest(activeThreadRef, pullRequestPanelTarget);
  };
  const addPullRequestSurfaceStable = useStableCallback(addPullRequestSurface);
  const onOpenToolDiffStable = useStableCallback((target: ToolCallDiffTarget) => {
    if (!isServerThread || !activeThreadRef) return;
    useDiffPanelStore.getState().selectToolCall(activeThreadRef, target);
    useRightPanelStore.getState().open(activeThreadRef, "diff");
    onDiffPanelOpen?.();
  });
  // oxlint-disable-next-line ocean/no-unreasoned-state-sync -- subscribes to the preview action bus to toggle the preview panel
  useEffect(
    () =>
      embedded
        ? undefined
        : subscribePreviewAction((action) => {
            if (action === "toggle-panel") togglePreviewPanelStable();
          }),
    [embedded, togglePreviewPanelStable],
  );

  const shortcuts = {
    "rightPanel.toggle": () => toggleRightPanel(),
    "rightPanel.toggleMaximized": ({ event }) => {
      if (!event.repeat) toggleRightPanelMaximized();
    },
    "threadPanel.toggle": () => toggleThreadPanel(),
    "rightPanel.close": ({ event }) => {
      if (!activeRightPanelSurface) return false;
      if (!event.repeat) closeRightPanelSurface(activeRightPanelSurface);
    },
    "diff.toggle": () => onToggleDiff(),
    "notebook.toggle": () => toggleNotebook(),
  } satisfies ChatShortcutCommands;

  return {
    shortcuts,
    activateRightPanelSurfaceStable,
    addDeviceSurfaceStable,
    addDiffSurfaceStable,
    addFilesSurfaceStable,
    addNotebookSurfaceStable,
    addPullRequestSurfaceStable,
    addPullRequestsSurfaceStable,
    closePreviewPanelStable,
    copyRightPanelFilePathStable,
    createBrowserSurface,
    createBrowserSurfaceStable,
    duplicateBrowserSurfaceStable,
    moveRightPanelSurfaceStable,
    onOpenToolDiffStable,
    onToggleDiffStable,
    openChangesFromThreadPanelStable,
    openFileSurfaceStable,
    toggleRightPanelMaximizedStable,
    toggleRightPanelStable,
    toggleThreadPanelStable,
  };
}
