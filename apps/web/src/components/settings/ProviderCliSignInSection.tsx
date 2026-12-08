import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@ocean/client-runtime/environment";
import { resolveProviderInstanceDisplayName } from "@ocean/client-runtime/state/provider-instance-display";
import {
  AuthTerminalOperateScope,
  ThreadId,
  type EnvironmentId,
  type ServerConfig,
  type ServerProvider,
} from "@ocean/contracts";
import * as Schema from "effect/Schema";
import { msg, T, useGT, Var } from "gt-react";
import { CopyIcon, ExternalLinkIcon, RefreshCwIcon, TerminalIcon } from "lucide-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import { TYPOGRAPHY_ADVANCED_STORAGE_KEY } from "../../appearanceFonts";
import { writeTextToClipboard } from "../../hooks/useCopyToClipboard";
import { useLocalStorage } from "../../hooks/useLocalStorage";
import { randomUUID } from "../../lib/utils";
import { resolveProviderCliSetup } from "../../onboarding/providerReadiness.logic";
import { serverEnvironment } from "../../state/server";
import { readEnvironmentScope, useEnvironmentScope } from "../../state/session";
import { terminalEnvironment } from "../../state/terminal";
import { useThreadRunningTerminalIds } from "../../state/terminalSessions";
import { useAtomCommand } from "../../state/use-atom-command";
import { TerminalViewport } from "../ThreadTerminalDrawer";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { SettingsRow } from "./settingsLayout";

const PROVIDER_SETUP_THREAD_ID = ThreadId.make("provider-cli-setup");

interface CliTerminalProps {
  readonly environmentId: EnvironmentId;
  readonly provider: ServerProvider;
  readonly cwd: string;
  readonly command: string;
  readonly keybindings: ServerConfig["keybindings"];
  readonly onCommandFinished: () => void;
  readonly onClose: () => void;
}

function ProviderCliTerminal({
  environmentId,
  provider,
  cwd,
  command,
  keybindings,
  onCommandFinished,
  onClose,
}: CliTerminalProps) {
  const canOperateTerminal = useEnvironmentScope(environmentId, AuthTerminalOperateScope);
  const gt = useGT();
  const [advancedTypography] = useLocalStorage(
    TYPOGRAPHY_ADVANCED_STORAGE_KEY,
    false,
    Schema.Boolean,
  );
  const openTerminal = useAtomCommand(terminalEnvironment.open, { reportFailure: false });
  const writeTerminal = useAtomCommand(terminalEnvironment.write, { reportFailure: false });
  const closeTerminal = useAtomCommand(terminalEnvironment.close, { reportFailure: false });
  const setupQueueRef = useRef(Promise.resolve());
  const setupGenerationRef = useRef(0);
  const activeSetupGenerationRef = useRef<number | null>(null);
  const [terminalId] = useState(() => `provider-cli-${provider.driver}-${randomUUID()}`);
  const threadRef = scopeThreadRef(environmentId, PROVIDER_SETUP_THREAD_ID);
  const [setupAttempt, setSetupAttempt] = useState(0);
  const [setupState, setSetupState] = useState<
    "preparing" | "ready" | "openFailed" | "writeFailed"
  >("preparing");
  const terminalReady = setupState === "ready" || setupState === "writeFailed";
  const commandRunning = useThreadRunningTerminalIds({
    environmentId,
    threadId: PROVIDER_SETUP_THREAD_ID,
  }).includes(terminalId);
  const commandStartedRef = useRef(false);
  const handleCommandFinished = useEffectEvent(onCommandFinished);

  // oxlint-disable-next-line ocean/no-unreasoned-state-sync -- the shell stays open after sign-in or install, so command exit is the signal to re-check provider status
  useEffect(() => {
    if (commandRunning) {
      commandStartedRef.current = true;
    } else if (commandStartedRef.current) {
      commandStartedRef.current = false;
      handleCommandFinished();
    }
  }, [commandRunning]);

  // oxlint-disable-next-line ocean/no-unreasoned-state-sync -- opens a setup PTY, pre-fills the command for review, and closes it on cleanup
  useEffect(() => {
    const generation = setupGenerationRef.current + 1;
    setupGenerationRef.current = generation;
    activeSetupGenerationRef.current = generation;
    // oxlint-disable-next-line react/set-state-in-effect -- Retrying or switching commands reopens the PTY and resets its preparing banner.
    setSetupState("preparing");

    setupQueueRef.current = setupQueueRef.current.then(async () => {
      if (activeSetupGenerationRef.current !== generation) return;
      if (!readEnvironmentScope(environmentId, AuthTerminalOperateScope)) {
        setSetupState("openFailed");
        return;
      }
      const opened = await openTerminal({
        environmentId,
        input: {
          threadId: PROVIDER_SETUP_THREAD_ID,
          terminalId,
          cwd,
          providerInstanceId: provider.instanceId,
        },
      });
      if (opened._tag !== "Success") {
        if (activeSetupGenerationRef.current === generation) setSetupState("openFailed");
        return;
      }
      if (activeSetupGenerationRef.current !== generation) return;
      if (!readEnvironmentScope(environmentId, AuthTerminalOperateScope)) {
        setSetupState("writeFailed");
        return;
      }
      const wrote = await writeTerminal({
        environmentId,
        input: { threadId: PROVIDER_SETUP_THREAD_ID, terminalId, data: command },
      });
      if (activeSetupGenerationRef.current !== generation) return;
      setSetupState(wrote._tag === "Success" ? "ready" : "writeFailed");
    });

    return () => {
      if (activeSetupGenerationRef.current === generation) {
        activeSetupGenerationRef.current = null;
      }
      setupQueueRef.current = setupQueueRef.current.then(async () => {
        if (!readEnvironmentScope(environmentId, AuthTerminalOperateScope)) return;
        await closeTerminal({
          environmentId,
          input: { threadId: PROVIDER_SETUP_THREAD_ID, terminalId, deleteHistory: true },
        });
      });
    };
  }, [
    closeTerminal,
    command,
    cwd,
    environmentId,
    openTerminal,
    provider.instanceId,
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- Retry bumps setupAttempt to reopen the PTY.
    setupAttempt,
    terminalId,
    writeTerminal,
  ]);

  return (
    <div
      data-thread-terminal-drawer
      className="mt-2 overflow-hidden rounded-lg border border-border/70 bg-background text-foreground"
    >
      <div className="flex items-center justify-between gap-2 border-b border-border/60 bg-background/60 px-3 py-1.5">
        <span className="text-2xs font-medium text-muted-foreground">
          {!canOperateTerminal ? (
            gt("This connection cannot control terminals.")
          ) : setupState === "writeFailed" ? (
            <T>
              Run{" "}
              <code className="rounded bg-muted px-1 font-mono">
                <Var>{command}</Var>
              </code>{" "}
              in this terminal.
            </T>
          ) : setupState === "ready" ? (
            gt("Review the command, then press Enter to run it.")
          ) : setupState === "openFailed" ? (
            gt("Could not open the setup terminal.")
          ) : (
            gt("Preparing command...")
          )}
        </span>
        <div className="flex items-center gap-1">
          {setupState === "openFailed" ? (
            <Button
              size="xs"
              variant="ghost"
              disabled={!canOperateTerminal}
              onClick={() => {
                if (readEnvironmentScope(environmentId, AuthTerminalOperateScope)) {
                  setSetupAttempt((value) => value + 1);
                }
              }}
            >
              <T>Retry</T>
            </Button>
          ) : null}
          <Button size="xs" variant="ghost-muted" onClick={onClose}>
            <T>Close</T>
          </Button>
        </div>
      </div>
      <div className="h-56">
        {terminalReady ? (
          <TerminalViewport
            threadRef={threadRef}
            threadId={PROVIDER_SETUP_THREAD_ID}
            terminalId={terminalId}
            terminalLabel={resolveProviderInstanceDisplayName(provider)}
            cwd={cwd}
            providerInstanceId={provider.instanceId}
            advancedTypography={advancedTypography}
            onSessionExited={onClose}
            autoFocus
            visible
            keybindings={keybindings}
          />
        ) : null}
      </div>
    </div>
  );
}

export function ProviderCliSignInSection({
  environmentId,
  environmentLabel,
  provider,
  readOnly,
}: {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly provider: ServerProvider;
  readonly readOnly: boolean;
}) {
  const gt = useGT();
  const serverConfig = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const canOperateTerminal = useEnvironmentScope(environmentId, AuthTerminalOperateScope);
  const refreshProviders = useAtomCommand(serverEnvironment.refreshProviders, {
    reportFailure: false,
  });
  const [terminalOpen, setTerminalOpen] = useState(false);
  const [refreshing, setRefreshing] = useState(false);

  const platform = serverConfig?.environment.platform.os ?? "unknown";
  const setup = resolveProviderCliSetup(provider, serverConfig?.settings, platform);
  if (setup === null) return null;

  const isInstall = !provider.installed;
  const command = isInstall ? setup.installCommand : setup.loginCommand;
  const providerName = resolveProviderInstanceDisplayName(provider);
  const canLaunchTerminal = !readOnly && canOperateTerminal && serverConfig !== null;

  const refreshStatus = async () => {
    if (refreshing) return;
    setRefreshing(true);
    try {
      await refreshProviders({ environmentId, input: { instanceId: provider.instanceId } });
    } finally {
      setRefreshing(false);
    }
  };

  return (
    <SettingsRow
      title={isInstall ? gt("Install") : gt("Sign in")}
      description={
        isInstall
          ? gt("Install {provider} on {environment}, then refresh status.", {
              provider: providerName,
              environment: environmentLabel,
            })
          : setup.signInHint
            ? setup.signInHint
            : gt("Sign in with the {provider} CLI on {environment}, then refresh status.", {
                provider: providerName,
                environment: environmentLabel,
              })
      }
      control={
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          {canLaunchTerminal ? (
            <Button
              size="sm"
              variant="outline"
              disabled={terminalOpen}
              onClick={() => setTerminalOpen(true)}
            >
              <TerminalIcon className="size-3.5" />
              {isInstall ? gt("Install") : gt("Sign in")}
            </Button>
          ) : null}
          <SharedTooltipTrigger
            render={
              <Button
                aria-label={gt("Copy command")}
                size="icon-sm"
                variant="ghost-muted"
                onClick={() => {
                  void writeTextToClipboard(command, {
                    target: "Provider setup command",
                    unavailableMessage: msg(
                      "Clipboard API is unavailable while copying the provider setup command.",
                    ),
                    failureMessage: msg(
                      "Failed to copy the provider setup command to the clipboard.",
                    ),
                  });
                }}
              >
                <CopyIcon />
              </Button>
            }
            label={<T>Copy command</T>}
          />
          <SharedTooltipTrigger
            render={
              <Button
                aria-label={gt("Refresh status")}
                size="icon-sm"
                variant="ghost-muted"
                disabled={refreshing}
                onClick={() => void refreshStatus()}
              >
                <RefreshCwIcon className="size-3.5" />
              </Button>
            }
            label={<T>Refresh status</T>}
          />
          {setup.documentationUrl ? (
            <Button
              size="sm"
              variant="ghost-muted"
              render={<a href={setup.documentationUrl} target="_blank" rel="noreferrer" />}
            >
              <T>Docs</T>
              <ExternalLinkIcon className="size-3" />
            </Button>
          ) : null}
        </div>
      }
    >
      <div className="space-y-2 py-2">
        <code className="block rounded-md bg-muted/60 px-2.5 py-1.5 font-mono text-xs text-foreground select-all [overflow-wrap:anywhere]">
          {command}
        </code>
        {terminalOpen && serverConfig !== null ? (
          <ProviderCliTerminal
            key={`${environmentId}:${provider.instanceId}:${command}`}
            environmentId={environmentId}
            provider={provider}
            cwd={serverConfig.cwd}
            command={command}
            keybindings={serverConfig.keybindings}
            onCommandFinished={() => void refreshStatus()}
            onClose={() => {
              setTerminalOpen(false);
              void refreshStatus();
            }}
          />
        ) : null}
      </div>
    </SettingsRow>
  );
}
