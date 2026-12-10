import type { ScopedThreadRef } from "@ocean/contracts";

import type { RightPanelSurface } from "../rightPanelStore";
import { isTauri } from "../env";
import { closePopoutWindow, openPopoutWindow, pinPopoutWindow } from "./popoutHost";
import { popoutKey, popoutLabel, popoutTargetOf, type PopoutMode } from "./popout.logic";
import { usePopoutStore } from "./popoutStore";

/**
 * Shows one tab Floating, Side or as a Window. Side closes its window; the tab never left the
 * panel, so there is nothing to restore. A request that cannot open leaves the tab where it is.
 */
export async function setSurfacePopoutMode(input: {
  readonly threadRef: ScopedThreadRef;
  readonly surface: RightPanelSurface;
  readonly mode: PopoutMode;
  readonly title: string;
}): Promise<PopoutMode> {
  const { threadRef, surface, mode, title } = input;
  const store = usePopoutStore.getState();
  const key = popoutKey(threadRef, surface.id);
  const current = store.entries[key];
  if (mode === "side") {
    if (current !== undefined) {
      store.returnToSide(key);
      closePopoutWindow(current.label);
    }
    return "side";
  }
  if (current?.mode === mode) return mode;
  const target = popoutTargetOf(threadRef, surface);
  if (target === null) return current?.mode ?? "side";

  if (current !== undefined) {
    if (isTauri()) {
      // The same window: only whether it floats changes.
      await pinPopoutWindow(current.label, mode === "floating")?.catch(() => {});
      store.set(key, { mode, label: current.label });
      return mode;
    }
    store.returnToSide(key);
    closePopoutWindow(current.label);
  }

  const taken = new Set(Object.values(usePopoutStore.getState().entries).map((e) => e.label));
  const label = popoutLabel(target.kind, taken);
  const opened = await openPopoutWindow({ label, target, title, mode });
  if (opened === null) return "side";
  usePopoutStore.getState().set(key, { mode: opened, label });
  return opened;
}
