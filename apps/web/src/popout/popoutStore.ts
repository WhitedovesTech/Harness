import { create } from "zustand";

import type { PopoutMode } from "./popout.logic";

export interface PopoutEntry {
  readonly mode: Exclude<PopoutMode, "side">;
  /** The window's name, which the desktop shell and the close watcher know it by. */
  readonly label: string;
}

interface PopoutStoreState {
  readonly entries: Readonly<Record<string, PopoutEntry>>;
  readonly set: (key: string, entry: PopoutEntry) => void;
  readonly returnToSide: (key: string) => void;
  /** Called when a window goes away, however it closed. */
  readonly returnLabelToSide: (label: string) => void;
}

/** Not persisted: a window does not outlive the page that opened it, so a reload returns every tab. */
export const usePopoutStore = create<PopoutStoreState>()((set) => ({
  entries: {},
  set: (key, entry) => set((state) => ({ entries: { ...state.entries, [key]: entry } })),
  returnToSide: (key) =>
    set((state) => {
      if (state.entries[key] === undefined) return state;
      const { [key]: _removed, ...rest } = state.entries;
      return { entries: rest };
    }),
  returnLabelToSide: (label) =>
    set((state) => {
      const remaining = Object.entries(state.entries).filter(([, entry]) => entry.label !== label);
      if (remaining.length === Object.keys(state.entries).length) return state;
      return { entries: Object.fromEntries(remaining) };
    }),
}));

export const selectPopoutMode =
  (key: string | null) =>
  (state: PopoutStoreState): PopoutMode =>
    (key === null ? undefined : state.entries[key]?.mode) ?? "side";
