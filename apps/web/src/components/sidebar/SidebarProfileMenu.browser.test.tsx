import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { SidebarProvider } from "../ui/sidebar";
import { SidebarProfileMenu } from "./SidebarProfileMenu";

const account = vi.hoisted(() => ({
  profile: { email: "ada@example.com", displayName: "Ada Lovelace" } as {
    email: string;
    displayName: string | null;
  } | null,
  signOut: vi.fn(async () => {}),
}));
vi.mock("../../account/accountSession", () => ({
  useAccountProfile: () => account.profile,
  signOut: account.signOut,
}));

function renderMenu() {
  return render(
    <SidebarProvider defaultOpen>
      <SidebarProfileMenu />
    </SidebarProvider>,
    { router: "/" },
  );
}

it("shows the profile and opens a menu of Settings, Usage and Log out", async () => {
  await using _screen = await renderMenu();
  const trigger = page.getByRole("button", { name: "Account menu" });
  await expect.element(trigger).toBeVisible();
  const text = trigger.element().textContent;
  expect(text).toContain("Ada Lovelace");
  expect(text).toContain("ada@example.com");
  expect(text?.startsWith("A")).toBe(true);

  await userEvent.click(trigger);
  const items = page.getByRole("menuitem");
  await expect.element(items.nth(2)).toBeVisible();
  expect(items.elements().map((item) => item.textContent?.trim())).toEqual([
    "Settings",
    "Usage",
    "Log out",
  ]);
});

it("navigates to Settings and Usage", async () => {
  await using screen = await renderMenu();
  await userEvent.click(page.getByRole("button", { name: "Account menu" }));
  await userEvent.click(page.getByRole("menuitem", { name: "Usage" }));
  await vi.waitFor(() => expect(screen.router?.state.location.pathname).toBe("/usage"));

  await userEvent.click(page.getByRole("button", { name: "Account menu" }));
  await userEvent.click(page.getByRole("menuitem", { name: "Settings" }));
  await vi.waitFor(() => expect(screen.router?.state.location.pathname).toBe("/settings"));
});

it("Log out calls signOut", async () => {
  account.signOut.mockClear();
  await using _screen = await renderMenu();
  await userEvent.click(page.getByRole("button", { name: "Account menu" }));
  await userEvent.click(page.getByRole("menuitem", { name: "Log out" }));
  expect(account.signOut).toHaveBeenCalledTimes(1);
});

it("falls back to Account while signed out", async () => {
  account.profile = null;
  await using _screen = await renderMenu();
  const trigger = page.getByRole("button", { name: "Account menu" });
  await expect.element(trigger).toBeVisible();
  expect(trigger.element().textContent).toBe("AAccount");
  account.profile = { email: "ada@example.com", displayName: "Ada Lovelace" };
});
