import { describe, expect, it, vi } from "vite-plus/test";
import { render } from "../../test/render";
import { UpdateChip } from "./UpdateChip";

const state = vi.hoisted(() => ({
  desktop: null as null | {
    status: string;
    availableVersion: string | null;
    downloadedVersion: string | null;
  },
  action: "none",
}));
vi.mock("~/state/desktopUpdate", () => ({ useDesktopUpdateState: () => state.desktop }));
vi.mock("~/state/environments", () => ({ useEnvironments: () => ({ environments: [] }) }));
vi.mock("@tanstack/react-router", async (original) => ({
  ...(await original<typeof import("@tanstack/react-router")>()),
  useNavigate: () => vi.fn(),
}));
vi.mock("./desktopUpdate.logic", async (original) => ({
  ...(await original<typeof import("./desktopUpdate.logic")>()),
  resolveDesktopUpdateButtonAction: () => state.action,
}));

describe("UpdateChip", () => {
  it("is hidden without an update", async () => {
    state.desktop = null;
    state.action = "none";
    await using screen = await render(<UpdateChip />);
    expect(screen.container.textContent).toBe("");
  });
  it("shows the available version", async () => {
    state.desktop = { status: "available", availableVersion: "2.4.1", downloadedVersion: null };
    state.action = "download";
    await using screen = await render(<UpdateChip />);
    expect(screen.container.textContent).toContain("Update 2.4.1");
  });
  it("offers restart when downloaded", async () => {
    state.desktop = { status: "downloaded", availableVersion: "2.4.1", downloadedVersion: "2.4.1" };
    state.action = "install";
    await using screen = await render(<UpdateChip />);
    expect(screen.container.textContent).toContain("Restart to update");
  });
});
