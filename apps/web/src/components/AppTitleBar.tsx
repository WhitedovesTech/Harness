import { useAtomValue } from "@effect/atom-react";
import { useGT } from "gt-react";
import { SearchIcon } from "lucide-react";
import { Link } from "@tanstack/react-router";

import { openCommandPalette } from "../commandPaletteBus";
import { shortcutLabelForCommand } from "../keybindings";
import { primaryServerKeybindingsAtom } from "../state/server";
import { useEnvironmentIdentities, usePrimaryEnvironmentId } from "../state/environments";
import { hasTauriFrame } from "../tauriWindow";
import { OceanWordmark } from "./OceanWordmark";
import { UpdateChip } from "./UpdateChip";

/**
 * The 36px app title bar spanning the window: app mark + workspace on the left,
 * the global search pill in the center, and (on Windows Tauri) the native
 * caption buttons fixed at the right edge. Drag region for Electron/Tauri.
 */
export function AppTitleBar() {
  const gt = useGT();
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const identities = useEnvironmentIdentities();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const workspaceName =
    identities.find((entry) => entry.environmentId === primaryEnvironmentId)?.label ?? null;
  const searchShortcut = shortcutLabelForCommand(keybindings, "commandPalette.toggle");
  const tauriFrame = hasTauriFrame();

  return (
    <header
      data-app-titlebar=""
      data-tauri-drag={tauriFrame ? "" : undefined}
      className="drag-region relative z-40 hidden h-9 shrink-0 cursor-default items-center gap-3 border-b border-border/70 bg-(--app-chrome-background) pr-2 pl-3 text-foreground select-none md:flex"
    >
      <Link
        to="/"
        aria-label={gt("Ocean home")}
        className="flex min-w-0 shrink-0 items-center gap-2 rounded-md text-sm font-semibold tracking-tight outline-hidden ring-ring focus-visible:ring-2 focus-visible:ring-inset"
      >
        <OceanWordmark aria-hidden className="size-4.5 shrink-0" />
        <span>{gt("Ocean")}</span>
        {workspaceName ? (
          <span className="truncate text-xs font-normal text-muted-foreground">
            {workspaceName}
          </span>
        ) : null}
      </Link>
      <div className="flex min-w-0 flex-1 items-center justify-center">
        <button
          type="button"
          onClick={() => openCommandPalette()}
          aria-label={gt("Search or run a command")}
          className="flex h-6.5 w-full max-w-md cursor-default items-center gap-2 rounded-full border border-border/70 bg-background/60 px-3 text-xs text-muted-foreground transition-colors outline-hidden hover:bg-background hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        >
          <SearchIcon aria-hidden className="size-3.5 shrink-0" />
          <span className="min-w-0 flex-1 truncate text-start">
            {gt("Search or run a command…")}
          </span>
          {searchShortcut ? (
            <kbd className="shrink-0 rounded border border-border/70 bg-muted/60 px-1 text-2xs">
              {searchShortcut}
            </kbd>
          ) : null}
        </button>
        <UpdateChip />
      </div>
      {/* Reserve the fixed native caption buttons; Electron WCO insets its own controls. */}
      {tauriFrame ? <div aria-hidden className="w-[138px] shrink-0" /> : null}
      <div
        aria-hidden
        className="hidden shrink-0 wco:block w-(--workspace-native-controls-inset)"
      />
    </header>
  );
}
