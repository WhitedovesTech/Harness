import type { BeastModeAuditEntry, EnvironmentId } from "@ocean/contracts";
import { useGT, useMessages } from "gt-react";
import { useSyncExternalStore } from "react";

import { beastModeEnvironment } from "../../state/beastMode";
import { useEnvironmentQuery } from "../../state/query";
import { Badge } from "../ui/badge";
import { describeAuditEntry, resultBadgeVariant, resultLabel } from "./beastMode.logic";

const subscribeToPageVisibility = (onChange: () => void) => {
  document.addEventListener("visibilitychange", onChange);
  return () => document.removeEventListener("visibilitychange", onChange);
};
const pageIsVisible = () => document.visibilityState === "visible";

/** True when this environment can drive its computer, so a live view of it makes sense. */
export function useBeastModeLiveAvailable(environmentId: EnvironmentId | null): boolean {
  const live = useEnvironmentQuery(
    environmentId === null ? null : beastModeEnvironment.live({ environmentId, input: {} }),
  );
  return live.data?.supported === true;
}

/**
 * What the agent is doing on this computer: the screen after each of its actions, and a line about
 * the newest one. Frames are fetched only while this is on screen and Beast Mode is on, one per
 * action, never on a timer.
 */
export function BeastModeLivePanel(props: {
  readonly environmentId: EnvironmentId;
  /** False while the tab is behind another, or the panel is closed. */
  readonly visible: boolean;
}) {
  const gt = useGT();
  const live = useEnvironmentQuery(
    beastModeEnvironment.live({ environmentId: props.environmentId, input: {} }),
  );
  const pageVisible = useSyncExternalStore(subscribeToPageVisibility, pageIsVisible, () => true);
  const state = live.data;

  if (state === null || !state.supported) {
    return <LiveNotice>{gt("Beast Mode cannot control this computer.")}</LiveNotice>;
  }
  if (!state.enabled) {
    return (
      <LiveNotice>{gt("Beast Mode is off. Nothing is captured until you turn it on.")}</LiveNotice>
    );
  }
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2 p-3" data-testid="beast-mode-live">
      <div className="relative flex min-h-0 flex-1 items-center justify-center overflow-hidden rounded-md border border-border/70 bg-muted/30">
        {props.visible && pageVisible ? (
          <LiveFrame environmentId={props.environmentId} />
        ) : (
          <p className="px-4 text-center text-xs text-muted-foreground">
            {gt("Paused while this tab is hidden.")}
          </p>
        )}
      </div>
      <ActionCaption action={state.lastAction} />
    </div>
  );
}

function LiveFrame({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const frame = useEnvironmentQuery(beastModeEnvironment.liveFrame({ environmentId, input: {} }));
  const current = frame.data;
  if (current !== null) {
    return (
      <img
        alt={gt("The computer's screen as the agent last saw it")}
        className="max-h-full max-w-full object-contain"
        height={current.imageHeight}
        src={`data:image/png;base64,${current.pngBase64}`}
        width={current.imageWidth}
      />
    );
  }
  return (
    <p className="px-4 text-center text-xs text-muted-foreground">
      {frame.error !== null
        ? gt("This connection cannot view the screen.")
        : gt("Waiting for the agent's first action.")}
    </p>
  );
}

function ActionCaption({ action }: { readonly action: BeastModeAuditEntry | null }) {
  const gt = useGT();
  const messages = useMessages();
  return (
    <p
      aria-live="polite"
      className="flex min-h-6 shrink-0 items-center gap-2 text-xs text-muted-foreground"
    >
      {action === null ? (
        gt("No actions yet.")
      ) : (
        <>
          <span className="min-w-0 truncate text-foreground">
            {describeAuditEntry(action, messages)}
          </span>
          <Badge variant={resultBadgeVariant(action.result)}>
            {resultLabel(action.result, messages)}
          </Badge>
        </>
      )}
    </p>
  );
}

function LiveNotice({ children }: { readonly children: string }) {
  return (
    <div className="flex min-h-0 flex-1 items-center justify-center p-8 text-center">
      <p className="max-w-sm text-sm text-muted-foreground">{children}</p>
    </div>
  );
}
