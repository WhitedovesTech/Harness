import { afterEach, describe, expect, it } from "vite-plus/test";

import { useSidebarQuickFilterStore } from "./sidebarQuickFilterStore";

describe("useSidebarQuickFilterStore", () => {
  afterEach(() => {
    useSidebarQuickFilterStore.setState({ quickFilter: "all" });
  });

  it("defaults to all and accepts agent-set filters", () => {
    expect(useSidebarQuickFilterStore.getState().quickFilter).toBe("all");
    useSidebarQuickFilterStore.getState().setQuickFilter("attention");
    expect(useSidebarQuickFilterStore.getState().quickFilter).toBe("attention");
    useSidebarQuickFilterStore.getState().setQuickFilter("running");
    expect(useSidebarQuickFilterStore.getState().quickFilter).toBe("running");
  });
});
