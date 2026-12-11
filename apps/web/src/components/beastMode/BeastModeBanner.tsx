import { T, useGT, Var } from "gt-react";
import { ShieldAlertIcon } from "lucide-react";

import { Button } from "../ui/button";
import { BEAST_MODE_KILL_HOTKEY } from "./beastMode.logic";

/**
 * Shown on every screen while Beast Mode is on. A solid red bar and a red frame around the whole
 * window, both static, so it cannot be mistaken for anything else and costs nothing to paint.
 */
export function BeastModeBanner({
  environmentLabel,
  hotkey,
  stopping,
  onStop,
}: {
  /** Null for this computer; otherwise the machine whose desktop an agent can drive. */
  readonly environmentLabel: string | null;
  readonly hotkey: boolean;
  readonly stopping: boolean;
  readonly onStop: () => void;
}) {
  const gt = useGT();
  return (
    <div
      role="alert"
      data-testid="beast-mode-banner"
      className="pointer-events-auto flex max-w-full flex-wrap items-center justify-center gap-x-3 gap-y-1 rounded-full bg-destructive px-3 py-1 text-sm text-white shadow-lg [-webkit-app-region:no-drag]"
    >
      <ShieldAlertIcon aria-hidden className="size-4 shrink-0" />
      <span className="font-medium">
        {environmentLabel === null ? (
          <T>Beast Mode is on: an agent can control this computer</T>
        ) : (
          <T>
            Beast Mode is on: an agent can control <Var>{environmentLabel}</Var>
          </T>
        )}
      </span>
      {hotkey ? (
        <span className="flex items-center gap-1 text-xs text-white/85">
          <T>Stop from anywhere:</T>
          <kbd className="rounded border border-white/40 px-1.5 font-sans font-medium text-white">
            {BEAST_MODE_KILL_HOTKEY}
          </kbd>
        </span>
      ) : null}
      <Button
        size="xs"
        variant="outline"
        disabled={stopping}
        aria-label={gt("Stop Beast Mode")}
        onClick={onStop}
      >
        <T>Stop</T>
      </Button>
    </div>
  );
}
