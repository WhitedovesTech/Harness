import { scopeThreadRef } from "@ocean/client-runtime/environment";
import type { BeastModeState, EnvironmentId } from "@ocean/contracts";
import { useGT } from "gt-react";
import { useEffect, useState } from "react";

import { beastModeEnvironment } from "../../state/beastMode";
import { useEnvironments, usePrimaryEnvironmentId } from "../../state/environments";
import { useQuietThreadShell } from "../../state/entities";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { hasTauriBeastModeHotkey, setTauriBeastModeHotkey } from "../../tauriWindow";
import { toastManager } from "../ui/toast";
import { BeastModeApprovalDialog } from "./BeastModeApprovalDialog";
import { BeastModeBanner } from "./BeastModeBanner";

/**
 * Raises Beast Mode's banner and approval prompts for every connected environment, on whatever
 * screen the user is on. Each environment's server pushes its state, so nothing polls.
 */
export function BeastModeCoordinator() {
  const { environments } = useEnvironments();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  return environments.map((environment) =>
    environment.connection.phase === "connected" && environment.serverConfig ? (
      <EnvironmentBeastMode
        key={environment.environmentId}
        environmentId={environment.environmentId}
        environmentLabel={environment.label}
        isLocal={environment.environmentId === primaryEnvironmentId}
      />
    ) : null,
  );
}

function EnvironmentBeastMode(props: {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly isLocal: boolean;
}) {
  const live = useEnvironmentQuery(
    beastModeEnvironment.live({ environmentId: props.environmentId, input: {} }),
  );
  // An older server has no stream, and a viewer without read access cannot see the state.
  if (live.data === null) return null;
  return <BeastModeSurfaces {...props} state={live.data} />;
}

function BeastModeSurfaces({
  environmentId,
  environmentLabel,
  isLocal,
  state,
}: {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly isLocal: boolean;
  readonly state: BeastModeState;
}) {
  const label = isLocal ? null : environmentLabel;
  return (
    <>
      {isLocal ? <LocalKillSwitch enabled={state.enabled} /> : null}
      {state.enabled ? (
        <>
          <div
            aria-hidden
            className="pointer-events-none fixed inset-0 z-[119] border-2 border-destructive"
          />
          <div className="pointer-events-none fixed inset-x-0 top-1 z-[120] flex justify-center px-14">
            <ActiveBanner environmentId={environmentId} label={label} hotkey={isLocal} />
          </div>
        </>
      ) : null}
      {state.pendingApprovals[0] === undefined ? null : (
        <ApprovalPrompt
          environmentId={environmentId}
          environmentLabel={label}
          approval={state.pendingApprovals[0]}
          moreWaiting={state.pendingApprovals.length - 1}
        />
      )}
    </>
  );
}

/** Where the desktop shell can listen, the global shortcut is armed exactly while Beast Mode is on. */
function LocalKillSwitch({ enabled }: { readonly enabled: boolean }) {
  // oxlint-disable-next-line ocean/no-unreasoned-state-sync -- arms and disarms the desktop shell's global shortcut to match the server's Beast Mode state
  useEffect(() => {
    if (!hasTauriBeastModeHotkey()) return;
    void setTauriBeastModeHotkey(enabled)?.catch(() => {});
    return () => {
      if (enabled) void setTauriBeastModeHotkey(false)?.catch(() => {});
    };
  }, [enabled]);
  return null;
}

function useStopFailureToast() {
  const gt = useGT();
  return () =>
    toastManager.add({
      type: "error",
      title: gt("Could not stop Beast Mode"),
      description: gt("Close Ocean to stop it. Beast Mode is off the next time Ocean starts."),
    });
}

function ActiveBanner({
  environmentId,
  label,
  hotkey,
}: {
  readonly environmentId: EnvironmentId;
  readonly label: string | null;
  readonly hotkey: boolean;
}) {
  const stop = useAtomCommand(beastModeEnvironment.stop, { reportFailure: false });
  const reportFailure = useStopFailureToast();
  const [stopping, setStopping] = useState(false);
  return (
    <BeastModeBanner
      environmentLabel={label}
      hotkey={hotkey && hasTauriBeastModeHotkey()}
      stopping={stopping}
      onStop={() => {
        setStopping(true);
        void stop({ environmentId, input: {} }).then((result) => {
          setStopping(false);
          if (result._tag !== "Success") reportFailure();
        });
      }}
    />
  );
}

function ApprovalPrompt({
  environmentId,
  environmentLabel,
  approval,
  moreWaiting,
}: {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string | null;
  readonly approval: BeastModeState["pendingApprovals"][number];
  readonly moreWaiting: number;
}) {
  const gt = useGT();
  const answer = useAtomCommand(beastModeEnvironment.answerApproval, { reportFailure: false });
  const [busy, setBusy] = useState(false);
  const thread = useQuietThreadShell(
    approval.threadId === null ? null : scopeThreadRef(environmentId, approval.threadId),
  );
  return (
    <BeastModeApprovalDialog
      approval={approval}
      environmentLabel={environmentLabel}
      threadTitle={
        approval.threadId === null ? null : thread?.title.trim() || gt("Untitled thread")
      }
      moreWaiting={moreWaiting}
      busy={busy}
      onAnswer={(decision) => {
        setBusy(true);
        void answer({ environmentId, input: { id: approval.id, decision } }).then((result) => {
          setBusy(false);
          // "That request already ended" means it timed out or was stopped; the next state drops it.
          if (result._tag !== "Success") {
            toastManager.add({
              type: "warning",
              title: gt("That request already ended"),
              description: gt("It timed out or Beast Mode was stopped before you answered."),
            });
          }
        });
      }}
    />
  );
}
