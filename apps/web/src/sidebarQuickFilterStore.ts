import { create } from "zustand";

import type { SidebarQuickFilter } from "./components/Sidebar.logic";

interface SidebarQuickFilterStoreState {
  quickFilter: SidebarQuickFilter;
  setQuickFilter: (filter: SidebarQuickFilter) => void;
}

/** The sidebar's thread filter, shared so agent UI commands can read and set it. */
export const useSidebarQuickFilterStore = create<SidebarQuickFilterStoreState>()((set) => ({
  quickFilter: "all",
  setQuickFilter: (quickFilter) => set({ quickFilter }),
}));
