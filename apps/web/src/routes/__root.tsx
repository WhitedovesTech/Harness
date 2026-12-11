import { type ServerLifecycleWelcomePayload } from "@ocean/contracts";
import { scopedProjectKey, scopeProjectRef } from "@ocean/client-runtime/environment";
import {
  Outlet,
  Link,
  redirect,
  createRootRoute,
  type ErrorComponentProps,
  useLocation,
  useNavigate,
  useRouter,
} from "@tanstack/react-router";
import { msg, T, useGT, Var } from "gt-react";
import { CheckIcon, CopyIcon } from "lucide-react";
import { lazy, Suspense, useEffect, useEffectEvent, useRef, useState } from "react";

import { APP_DISPLAY_NAME, APP_VERSION } from "../branding";
import { AccountGate } from "../account/AccountGate";
import { AppSidebarLayout } from "../components/AppSidebarLayout";
import { CommandPalette } from "../components/CommandPalette";
import { DevReplayHost } from "../components/DevReplayHost";
import { FirstRunGate } from "../components/onboarding/FirstRunGate";
import { SnapShotCoordinator } from "../components/desktop/SnapShotCoordinator";
import { DesktopAppActivationCoordinator } from "../components/desktop/DesktopAppActivationCoordinator";
import { DesktopWebLinkCoordinator } from "../components/desktop/DesktopWebLinkCoordinator";
import { RunningThreadKeepAlive } from "../components/desktop/RunningThreadKeepAlive";
import { ReopenClosedViewShortcut } from "../components/ReopenClosedViewShortcut";
import { TauriCaption } from "../components/TauriCaption";
import { ChatGptWelcomeCoordinator } from "../components/settings/ChatGptWelcomeCoordinator";
import { useCopyToClipboard } from "../hooks/useCopyToClipboard";
import { Button } from "../components/ui/button";
import { StandalonePage, StandalonePageHeader } from "../components/ui/standalone-page";
import { SharedTooltipProvider } from "../components/ui/shared-tooltip";
import { AnchoredToastProvider, ToastProvider } from "../components/ui/toast";
import { isElectron } from "../env";
import { useClientSettings } from "../hooks/useSettings";
import {
  deriveLogicalProjectKeyFromSettings,
  derivePhysicalProjectKeyFromPath,
  selectProjectGroupingSettings,
} from "@ocean/client-runtime/state/project-grouping";
import { useUiStateStore } from "../uiStateStore";
import { resolveInitialServerAuthGateState } from "../environments/primary";
import { GUEST_PAGE_PATH } from "../guestPage";
import { hasHostedPairingRequest, isHostedStaticApp } from "../hostedPairing";
import { useHostedPromptLinkLanding } from "../components/promptLinks/HostedPromptLinkLanding";
import { isLocalEnvironmentDisabled } from "../localEnvironment";
import { useAtomValue } from "@effect/atom-react";
import { primaryServerConfigAtom, primaryServerWelcomeAtom } from "../state/server";
import { readProject } from "../state/entities";
import { useEnvironments } from "../state/environments";

import { getDesktopSnapShotBridge } from "../lib/desktopSnapShot";
import { isChunkLoadError } from "../lib/chunkReloadGuard";
import { shouldResumeSnapShotSetupOnStartup } from "../lib/snapShotSetupResume";

// Dialog and toast hosts are not part of the first paint: each reads its pending state from a
// store/atom on mount, so loading their chunks after the shell keeps the startup chunk smaller
// without losing a dialog that was requested in the meantime.
const CustomSnoozeDialogHost = lazy(() =>
  import("../components/CustomSnoozeDialog").then((module) => ({
    default: module.CustomSnoozeDialogHost,
  })),
);
const GuestShareDialogHost = lazy(() =>
  import("../components/chat/GuestShareControls").then((module) => ({
    default: module.GuestShareDialogHost,
  })),
);
const VaultDialogHost = lazy(() =>
  import("../components/chat/VaultDialog").then((module) => ({
    default: module.VaultDialogHost,
  })),
);
const UseInAnotherAppDialogHost = lazy(() =>
  import("../components/mcp/UseInAnotherAppDialog").then((module) => ({
    default: module.UseInAnotherAppDialogHost,
  })),
);
const AddProjectToMachineDialogHost = lazy(() =>
  import("../components/AddProjectToMachineDialog").then((module) => ({
    default: module.AddProjectToMachineDialogHost,
  })),
);
const ConfirmDialogHost = lazy(() =>
  import("../components/ConfirmDialogHost").then((module) => ({
    default: module.ConfirmDialogHost,
  })),
);
const WorktreeLayoutApprovalDialogHost = lazy(() =>
  import("../components/WorktreeLayoutApprovalDialogHost").then((module) => ({
    default: module.WorktreeLayoutApprovalDialogHost,
  })),
);
const ConnectOnboardingDialog = lazy(() =>
  import("../components/cloud/ConnectOnboardingDialog").then((module) => ({
    default: module.ConnectOnboardingDialog,
  })),
);
const RelayClientInstallDialog = lazy(() =>
  import("../components/cloud/RelayClientInstallDialog").then((module) => ({
    default: module.RelayClientInstallDialog,
  })),
);
const SshPasswordPromptDialog = lazy(() =>
  import("../components/desktop/SshPasswordPromptDialog").then((module) => ({
    default: module.SshPasswordPromptDialog,
  })),
);
const BeastModeCoordinator = lazy(() =>
  import("../components/beastMode/BeastModeCoordinator").then((module) => ({
    default: module.BeastModeCoordinator,
  })),
);
const ProjectCloneToastCoordinator = lazy(() =>
  import("../components/ProjectCloneToastCoordinator").then((module) => ({
    default: module.ProjectCloneToastCoordinator,
  })),
);
const ConnectDeviceApprovalCoordinator = lazy(() =>
  import("../components/ConnectDeviceApprovalCoordinator").then((module) => ({
    default: module.ConnectDeviceApprovalCoordinator,
  })),
);
const ThemeEditorHost = lazy(() =>
  import("../components/settings/ThemeEditorHost").then((module) => ({
    default: module.ThemeEditorHost,
  })),
);

export const Route = createRootRoute({
  beforeLoad: async ({ location }) => {
    // Guest links open on the owner's tunnel host in a browser with no T3 session, and must
    // not trigger pairing or an environment connection.
    if (location.pathname === GUEST_PAGE_PATH) {
      return {
        authGateState: {
          status: "guest",
        } as const,
      };
    }

    if (location.pathname === "/pair" && hasHostedPairingRequest(new URL(window.location.href))) {
      return {
        authGateState: {
          status: "hosted-pairing",
        } as const,
      };
    }

    if (isLocalEnvironmentDisabled() || isHostedStaticApp(new URL(window.location.href))) {
      return {
        authGateState: {
          status: "hosted-static",
        } as const,
      };
    }

    const authGateState = await resolveInitialServerAuthGateState();
    if (authGateState.status === "authenticated") {
      // Idempotent, so every navigation can ask for it. Loaded on demand so the OTLP exporter
      // stays out of the startup chunk; traces before the delegate lands are dropped, as they
      // were while the runtime was being built.
      void import("../observability/clientTracing")
        .then((module) => module.configureClientTracing())
        .catch(() => {});
    }
    if (
      authGateState.status === "authenticated" &&
      getDesktopSnapShotBridge() &&
      shouldResumeSnapShotSetupOnStartup() &&
      location.pathname !== "/settings/snap-shot"
    ) {
      throw redirect({ to: "/settings/snap-shot", replace: true });
    }
    return {
      authGateState,
    };
  },
  component: RootRouteView,
  errorComponent: RootRouteErrorView,
  notFoundComponent: RootRouteNotFoundView,
  head: () => ({
    meta: [{ name: "title", content: APP_DISPLAY_NAME }],
  }),
});

function RootRouteNotFoundView() {
  return (
    <main className="flex min-h-0 min-w-0 flex-1 items-center justify-center p-6">
      <div className="flex max-w-sm flex-col items-center gap-4 text-center">
        <h1 className="text-lg font-medium text-foreground">
          <T>Page not found</T>
        </h1>
        <p className="text-sm text-muted-foreground">
          <T>
            This link doesn't point to a page in <Var>{APP_DISPLAY_NAME}</Var>. Go home to choose a
            project or start a thread.
          </T>
        </p>
        <Button render={<Link to="/" replace />}>
          <T>Go home</T>
        </Button>
      </div>
    </main>
  );
}

function RootRouteView() {
  const { authGateState } = Route.useRouteContext();
  const pathname = useLocation({ select: (location) => location.pathname });
  // AccountGate only watches the host's optional Control sign-in (and refreshes the
  // status Account settings reads); it never blocks the app shell.
  const watchesAccountStatus =
    authGateState.status === "authenticated" &&
    !["/pair", "/connect", "/connect-agent", "/approve-agent"].includes(pathname);
  // Above every branch: app services raise toasts for the whole page, so the surface they write to
  // must not unmount when the root switches branches (for example /welcome to the app shell).
  return (
    <ToastProvider>
      <AnchoredToastProvider>
        {/* One tooltip for every trigger in the app: mounting a tooltip per trigger made opening a
            thread, panel or message pay for tooltips nobody hovers. */}
        <SharedTooltipProvider>
          <TauriCaption />
          {watchesAccountStatus ? (
            <AccountGate>
              <RootRouteBranch />
            </AccountGate>
          ) : authGateState.status === "hosted-static" ? (
            <HostedAccountBranch pathname={pathname} />
          ) : (
            <RootRouteBranch />
          )}
        </SharedTooltipProvider>
      </AnchoredToastProvider>
    </ToastProvider>
  );
}

function HostedAccountBranch({ pathname }: { pathname: string }) {
  const { environments } = useEnvironments();
  const routedId = pathname.split("/")[1];
  const environment =
    environments.find((candidate) => candidate.environmentId === routedId) ?? environments[0];
  if (
    !environment ||
    ["/settings/connections", "/pair", "/connect", "/connect-agent", "/approve-agent"].includes(
      pathname,
    )
  ) {
    return <RootRouteBranch />;
  }
  return (
    <AccountGate key={environment.environmentId} environmentId={environment.environmentId}>
      <RootRouteBranch />
    </AccountGate>
  );
}

function RootRouteBranch() {
  const pathname = useLocation({ select: (location) => location.pathname });
  const { authGateState } = Route.useRouteContext();
  const primaryEnvironmentAuthenticated = authGateState.status === "authenticated";
  // A sync IPC read; the setting only changes across a relaunch.
  const [localEnvironmentDisabled] = useState(isLocalEnvironmentDisabled);
  // Once true, stays true: a visit to /welcome means the bootstrap already chose a route.
  const [returningFromWelcome, setReturningFromWelcome] = useState(pathname === "/welcome");
  if (pathname === "/welcome" && !returningFromWelcome) setReturningFromWelcome(true);
  const hostedPromptLinkLanding = useHostedPromptLinkLanding(
    authGateState.status === "hosted-static",
  );

  if (pathname === GUEST_PAGE_PATH) return <Outlet />;

  if (
    pathname === "/pair" ||
    pathname === "/connect" ||
    pathname === "/connect-agent" ||
    pathname === "/approve-agent"
  ) {
    return <Outlet />;
  }

  // Handle links before onboarding redirects lose them.
  if (hostedPromptLinkLanding !== null) {
    return hostedPromptLinkLanding;
  }

  const isWelcome = pathname === "/welcome";
  if (authGateState.status !== "authenticated" && authGateState.status !== "hosted-static") {
    return <Outlet />;
  }

  // A pop-out window shows one tab with no sidebar, but must still raise Beast Mode's banner and
  // approvals: an agent can act while only this window is in front.
  if (pathname.startsWith("/popout/")) {
    return (
      <>
        <Suspense fallback={null}>
          <ConfirmDialogHost />
          <BeastModeCoordinator />
        </Suspense>
        <Outlet />
      </>
    );
  }

  // Settings can reopen /welcome mid-session, so it mounts everything the app does except the
  // first-run gate and the event router, whose first navigation would leave the page.
  const appHosts = (
    <>
      {primaryEnvironmentAuthenticated || localEnvironmentDisabled ? (
        <>
          <DesktopAppActivationCoordinator />
          <DesktopWebLinkCoordinator />
        </>
      ) : null}
      {isElectron ? <RunningThreadKeepAlive /> : null}
      <Suspense fallback={null}>
        <RelayClientInstallDialog />
        <ConnectOnboardingDialog />
        <SshPasswordPromptDialog />
      </Suspense>
      <SnapShotCoordinator />
      <ReopenClosedViewShortcut />
      <Suspense fallback={null}>
        <ConfirmDialogHost />
        <WorktreeLayoutApprovalDialogHost />
        <CustomSnoozeDialogHost />
        <GuestShareDialogHost />
        <VaultDialogHost />
        <ProjectCloneToastCoordinator />
        <BeastModeCoordinator />
        <ConnectDeviceApprovalCoordinator />
        <AddProjectToMachineDialogHost />
        <UseInAnotherAppDialogHost />
      </Suspense>
      {import.meta.env.DEV && primaryEnvironmentAuthenticated ? <DevReplayHost /> : null}
    </>
  );
  const appShell = (
    <CommandPalette>
      {/* Setup starts with an empty workspace, so the Welcome page has no thread list. */}
      <AppSidebarLayout showSidebar={!isWelcome}>
        <Outlet />
      </AppSidebarLayout>
    </CommandPalette>
  );

  return (
    <>
      <ChatGptWelcomeCoordinator />
      {isWelcome ? (
        <>
          {appHosts}
          {appShell}
        </>
      ) : (
        <FirstRunGate
          enabled={primaryEnvironmentAuthenticated}
          hostedStatic={authGateState.status === "hosted-static"}
        >
          {appHosts}
          {primaryEnvironmentAuthenticated ? (
            <EventRouter skipInitialBootstrapNavigation={returningFromWelcome} />
          ) : null}
          {appShell}
        </FirstRunGate>
      )}
      {/* Above both shells and the router, so drafts survive navigation, including to /welcome. */}
      <Suspense fallback={null}>
        <ThemeEditorHost />
      </Suspense>
    </>
  );
}

function RootRouteErrorView({ error }: ErrorComponentProps) {
  const router = useRouter();
  const gt = useGT();
  const message = errorMessage(error) ?? gt("An unexpected router error occurred.");
  // Router pathname rather than window.location: desktop uses hash history, where the window path is always "/".
  const pathname = useLocation({ select: (location) => location.pathname });
  const report = errorReport(error, pathname);

  return (
    <StandalonePage>
      <StandalonePageHeader title={gt("Something went wrong.")} description={message} />

      <div className="mt-5 flex flex-wrap gap-2">
        <Button
          size="sm"
          onClick={() =>
            isChunkLoadError(error) ? window.location.reload() : void router.invalidate()
          }
        >
          <T>Try again</T>
        </Button>
        <Button size="sm" variant="outline" onClick={() => window.location.reload()}>
          <T>Reload app</T>
        </Button>
        <CopyErrorButton report={report} />
      </div>

      <div className="mt-5 overflow-hidden rounded-lg border border-border/70 bg-background/55">
        <p className="px-3 py-1.5 text-xs font-medium text-muted-foreground">
          <T>Error report</T>
        </p>
        <pre className="max-h-64 overflow-auto border-t border-border/70 bg-background/80 px-3 py-2 text-xs whitespace-pre-wrap text-foreground/85">
          {report}
        </pre>
      </div>
    </StandalonePage>
  );
}

function CopyErrorButton({ report }: { report: string }) {
  const { copyToClipboard, isCopied } = useCopyToClipboard({
    target: {
      target: "error-report",
      unavailableMessage: msg("Clipboard API is unavailable while copying error-report."),
      failureMessage: msg("Failed to copy error-report to the clipboard."),
    },
  });
  const gt = useGT();

  return (
    <Button size="sm" variant="outline" onClick={() => copyToClipboard(report)}>
      {isCopied ? <CheckIcon className="text-success" /> : <CopyIcon />}
      {isCopied ? gt("Copied") : gt("Copy error")}
    </Button>
  );
}

function errorMessage(error: unknown): string | null {
  if (error instanceof Error && error.message.trim().length > 0) {
    return error.message;
  }

  if (typeof error === "string" && error.trim().length > 0) {
    return error;
  }

  return null;
}

function errorDetails(error: unknown): string {
  if (error instanceof Error) {
    return error.stack ?? error.message;
  }

  if (typeof error === "string") {
    return error;
  }

  try {
    return JSON.stringify(error, null, 2);
  } catch {
    // oxlint-disable-next-line ocean/no-untranslated-copy -- error report pasted into bug reports
    return "No additional error details are available.";
  }
}

const MAX_ERROR_CAUSE_DEPTH = 5;

// Use only pathname to keep query tokens off the clipboard.
function errorReport(error: unknown, pathname: string): string {
  const lines = [
    `${APP_DISPLAY_NAME} ${APP_VERSION}`,
    `Path: ${pathname}`,
    `Time: ${new Date().toISOString()}`,
    "",
    errorDetails(error),
  ];
  let cause = error instanceof Error ? error.cause : undefined;
  for (let depth = 0; cause !== undefined && depth < MAX_ERROR_CAUSE_DEPTH; depth += 1) {
    lines.push("", "Caused by:", errorDetails(cause));
    cause = cause instanceof Error ? cause.cause : undefined;
  }
  return lines.join("\n");
}

function EventRouter({
  skipInitialBootstrapNavigation,
}: {
  readonly skipInitialBootstrapNavigation: boolean;
}) {
  const navigate = useNavigate();
  const pathname = useLocation({ select: (loc) => loc.pathname });
  const projectGroupingSettings = useClientSettings(selectProjectGroupingSettings);
  const serverConfig = useAtomValue(primaryServerConfigAtom);
  const serverWelcome = useAtomValue(primaryServerWelcomeAtom);
  const readPathname = useEffectEvent(() => pathname);
  const handledBootstrapThreadIdRef = useRef<string | null>(null);
  const skipInitialBootstrapNavigationRef = useRef(skipInitialBootstrapNavigation);

  const handleWelcome = useEffectEvent((payload: ServerLifecycleWelcomePayload | null) => {
    if (!payload) return;

    void (async () => {
      if (!payload.bootstrapProjectId || !payload.bootstrapThreadId) {
        return;
      }
      const bootstrapProject = readProject(
        scopeProjectRef(payload.environment.environmentId, payload.bootstrapProjectId),
      );
      const bootstrapProjectKey =
        (bootstrapProject
          ? deriveLogicalProjectKeyFromSettings(bootstrapProject, projectGroupingSettings)
          : null) ??
        (serverConfig?.cwd
          ? derivePhysicalProjectKeyFromPath(payload.environment.environmentId, serverConfig.cwd)
          : null) ??
        scopedProjectKey(
          scopeProjectRef(payload.environment.environmentId, payload.bootstrapProjectId),
        );
      useUiStateStore.getState().setProjectExpanded(bootstrapProjectKey, true);

      if (readPathname() !== "/") {
        return;
      }
      if (skipInitialBootstrapNavigationRef.current) {
        skipInitialBootstrapNavigationRef.current = false;
        handledBootstrapThreadIdRef.current = payload.bootstrapThreadId;
        return;
      }
      if (handledBootstrapThreadIdRef.current === payload.bootstrapThreadId) {
        return;
      }
      await navigate({
        to: "/$environmentId/$threadId",
        params: {
          environmentId: payload.environment.environmentId,
          threadId: payload.bootstrapThreadId,
        },
        replace: true,
      });
      handledBootstrapThreadIdRef.current = payload.bootstrapThreadId;
    })().catch(() => undefined);
  });

  // oxlint-disable-next-line ocean/no-unreasoned-state-sync -- expands the bootstrap project in the UI store and navigates the router on a server welcome
  useEffect(() => {
    handleWelcome(serverWelcome);
  }, [serverWelcome]);

  return null;
}
