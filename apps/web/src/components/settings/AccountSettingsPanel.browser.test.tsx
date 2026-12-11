import type { AccountAction, AccountResult } from "@ocean/contracts/account";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";

import "../../index.css";

const state = vi.hoisted(() => ({
  entries: [] as Array<{ name: string; createdAt: string; updatedAt: string }>,
  accountAction: vi.fn<(action: unknown) => Promise<unknown>>(),
  signOut: vi.fn<() => Promise<void>>(),
  status: null as unknown,
  profile: null as unknown,
}));

vi.mock(import("../../account/accountSession"), async (original) => ({
  ...(await original()),
  accountAction: ((action: unknown) => state.accountAction(action)) as never,
  signOut: (() => state.signOut()) as never,
  useAccountStatus: (() => state.status) as never,
  useAccountProfile: (() => state.profile) as never,
}));
vi.mock(import("./settingsSearch"), async (original) => ({
  ...(await original()),
  useSearchableSetting: (() => () => ({})) as never,
}));
vi.mock(import("./settingsLayout"), async (original) => ({
  ...(await original()),
  SettingsPageContainer: (({ children }: { children: ReactNode }) => (
    <div>{children}</div>
  )) as never,
  SettingsSection: (({
    id,
    title,
    headerAction,
    children,
  }: {
    id?: string;
    title: string;
    headerAction?: ReactNode;
    children: ReactNode;
  }) => (
    <section id={id}>
      <h2>{title}</h2>
      {headerAction}
      {children}
    </section>
  )) as never,
  SettingsRow: (({
    title,
    description,
    control,
    children,
  }: {
    title: ReactNode;
    description?: ReactNode;
    control?: ReactNode;
    children?: ReactNode;
  }) => (
    <div>
      <div>{title}</div>
      {description ? <p>{description}</p> : null}
      {control}
      {children}
    </div>
  )) as never,
}));

import { AccountSettingsPanel } from "./AccountSettingsPanel";

type Entry = { name: string; createdAt: string; updatedAt: string };

const THIS_DEVICE = "device-this-host";

function resetAccount(entries: Entry[]) {
  state.entries = entries.map((entry) => ({ ...entry }));
  state.status = {
    _tag: "status",
    profile: { email: "owner@example.test", displayName: null },
    address: "https://control.example.test",
    appVersion: "0.1.12",
    canManage: true,
    geminiLiveAvailable: false,
    sessionPersistenceAvailable: true,
    deviceId: THIS_DEVICE,
  };
  state.profile = { email: "owner@example.test", displayName: null };
  state.accountAction.mockReset();
  state.accountAction.mockImplementation(async (rawAction) => {
    const action = rawAction as AccountAction;
    switch (action._tag) {
      case "devices":
        return {
          _tag: "devices",
          devices: [
            {
              deviceId: THIS_DEVICE,
              platform: "desktop",
              os: "darwin",
              appVersion: "0.1.12",
              lastSeen: new Date().toISOString(),
            },
            {
              deviceId: "device-phone",
              platform: "ios",
              os: "iOS 19",
              appVersion: "0.1.11",
              lastSeen: new Date(Date.now() - 3 * 60_000).toISOString(),
            },
            {
              deviceId: "device-windows",
              platform: "desktop",
              os: "win32",
              appVersion: "0.1.12",
              lastSeen: new Date(Date.now() - 60_000).toISOString(),
            },
          ],
        } satisfies AccountResult;
      case "vaultList":
        return { _tag: "vault", entries: state.entries } satisfies AccountResult;
      case "vaultSet": {
        const at = new Date().toISOString();
        const others = state.entries.filter((entry) => entry.name !== action.name);
        state.entries = [...others, { name: action.name, createdAt: at, updatedAt: at }];
        return { _tag: "done" } satisfies AccountResult;
      }
      case "vaultRemove":
        state.entries = state.entries.filter((entry) => entry.name !== action.name);
        return { _tag: "done" } satisfies AccountResult;
      case "changePassword":
        return { _tag: "done" } satisfies AccountResult;
      default:
        throw new Error(`Unexpected account action ${action._tag}`);
    }
  });
  state.signOut.mockReset();
  state.signOut.mockResolvedValue(undefined);
}

describe("AccountSettingsPanel", () => {
  it("offers optional sign-in and loads no cloud data when signed out", async () => {
    resetAccount([]);
    state.status = {
      _tag: "status",
      profile: null,
      address: "https://control.example.test",
      appVersion: "0.1.12",
      canManage: true,
      geminiLiveAvailable: false,
      sessionPersistenceAvailable: true,
      deviceId: THIS_DEVICE,
    };
    state.profile = null;
    await using _screen = await render(<AccountSettingsPanel />, { router: false });

    await expect
      .element(
        page.getByText(
          "Signing in is optional. Your Ocean account enables synced Vault secrets, device presence and updates; this workspace works without one.",
        ),
      )
      .toBeVisible();
    await expect.element(page.getByLabelText("Email")).toBeVisible();
    await expect.element(page.getByRole("button", { name: "Sign in" })).toBeVisible();
    expect(state.accountAction).not.toHaveBeenCalledWith({ _tag: "devices" });
    expect(state.accountAction).not.toHaveBeenCalledWith({ _tag: "vaultList" });
    expect(document.body.textContent).not.toContain("Log out");
  });

  it("loads devices and the vault when the page opens and marks this device", async () => {
    resetAccount([]);
    await using _screen = await render(<AccountSettingsPanel />, { router: false });

    await expect.element(page.getByText("This device")).toBeVisible();
    await expect.element(page.getByText("iOS · iOS 19")).toBeVisible();
    await expect.element(page.getByText("Desktop · macOS")).toBeVisible();
    await expect.element(page.getByText("Desktop · Windows")).toBeVisible();
    expect(document.body.textContent).not.toContain("win32");
    expect(document.body.textContent).not.toContain("darwin");
    await expect.element(page.getByText("No secrets yet")).toBeVisible();
    expect(state.accountAction).toHaveBeenCalledWith({ _tag: "devices" });
    expect(state.accountAction).toHaveBeenCalledWith({ _tag: "vaultList" });
    expect(document.body.textContent).not.toContain("Refresh Vault");
  });

  it("adds a secret from the dialog and lists it afterward", async () => {
    resetAccount([]);
    await using _screen = await render(<AccountSettingsPanel />, { router: false });

    await page.getByRole("button", { name: "Add secret" }).click();
    await expect.element(page.getByRole("heading", { name: "Add secret" })).toBeVisible();
    await userEvent.fill(page.getByLabelText("Secret name"), "OPENAI_API_KEY");
    await userEvent.fill(page.getByLabelText("Secret value"), "sk-test-value");
    await page.getByRole("button", { name: "Save secret" }).click();

    await expect.element(page.getByText("OPENAI_API_KEY")).toBeVisible();
    expect(state.accountAction).toHaveBeenCalledWith({
      _tag: "vaultSet",
      name: "OPENAI_API_KEY",
      value: "sk-test-value",
    });
    await expect.element(page.getByRole("heading", { name: "Add secret" })).not.toBeInTheDocument();
  });

  it("edits a secret with its name kept and only the value replaced", async () => {
    resetAccount([
      { name: "DB_PASSWORD", createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:00:00Z" },
    ]);
    await using _screen = await render(<AccountSettingsPanel />, { router: false });

    await page.getByRole("button", { name: "Edit" }).click();
    await expect.element(page.getByRole("heading", { name: "Edit secret" })).toBeVisible();
    await expect.element(page.getByLabelText("Secret name")).toHaveValue("DB_PASSWORD");
    await userEvent.fill(page.getByLabelText("Secret value"), "rotated-value");
    await page.getByRole("button", { name: "Save secret" }).click();

    await vi.waitFor(() =>
      expect(state.accountAction).toHaveBeenCalledWith({
        _tag: "vaultSet",
        name: "DB_PASSWORD",
        value: "rotated-value",
      }),
    );
  });

  it("removes a secret and refreshes the list", async () => {
    resetAccount([
      { name: "DB_PASSWORD", createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:00:00Z" },
    ]);
    await using _screen = await render(<AccountSettingsPanel />, { router: false });

    await page.getByRole("button", { name: "Remove" }).click();
    await expect.element(page.getByText("No secrets yet")).toBeVisible();
    expect(state.accountAction).toHaveBeenCalledWith({ _tag: "vaultRemove", name: "DB_PASSWORD" });
  });

  it("changes the password from its dialog and closes it on success", async () => {
    resetAccount([]);
    await using _screen = await render(<AccountSettingsPanel />, { router: false });

    await page.getByRole("button", { name: "Change password" }).click();
    await expect.element(page.getByRole("heading", { name: "Change password" })).toBeVisible();
    await userEvent.fill(page.getByLabelText("Current password"), "current-password-2026");
    await userEvent.fill(page.getByLabelText("New password"), "next-password-2026");
    await page.getByRole("button", { name: "Change password" }).last().click();

    await vi.waitFor(() =>
      expect(state.accountAction).toHaveBeenCalledWith({
        _tag: "changePassword",
        currentPassword: "current-password-2026",
        newPassword: "next-password-2026",
      }),
    );
    await expect.element(page.getByLabelText("New password")).not.toBeInTheDocument();
  });

  it("logs out from the bottom row", async () => {
    resetAccount([]);
    await using _screen = await render(<AccountSettingsPanel />, { router: false });

    await page.getByRole("button", { name: "Log out" }).click();
    await vi.waitFor(() => expect(state.signOut).toHaveBeenCalledTimes(1));
  });
});
