import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { SidebarProvider } from "../ui/sidebar";
import { SidebarChromeFooter } from "./SidebarChrome";

vi.mock("../../account/accountSession", () => ({
  useAccountProfile: () => ({ email: "ada@example.com", displayName: "Ada Lovelace" }),
  signOut: vi.fn(async () => {}),
}));

vi.mock(import("./SidebarUpdatePill"), () => ({
  SidebarUpdateArchitectureWarning: () => null,
}));

vi.mock(import("./SidebarThreadUndoNotice"), () => ({
  SidebarThreadUndoNotice: () => null,
}));

it("shows a Usage entry that navigates to the Usage page", async () => {
  await using screen = await render(
    <SidebarProvider defaultOpen>
      <SidebarChromeFooter />
    </SidebarProvider>,
    { router: "/" },
  );

  const usage = page.getByRole("button", { name: "Usage" });
  await expect.element(usage).toBeVisible();

  await userEvent.click(usage);
  await vi.waitFor(() => expect(screen.router?.state.location.pathname).toBe("/usage"));
  await expect
    .element(page.getByRole("button", { name: "Usage" }))
    .toHaveAttribute("aria-current", "page");
});
