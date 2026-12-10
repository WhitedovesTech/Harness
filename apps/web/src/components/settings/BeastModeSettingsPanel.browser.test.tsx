import { render } from "../../../test/render";
import { RegistryProvider } from "@effect/atom-react";
import { EnvironmentId, ThreadId, type BeastModeState } from "@ocean/contracts";
import type { ReactNode } from "react";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import "~/index.css";

const environmentId = EnvironmentId.make("env-1");

const state = vi.hoisted(() => ({
  live: null as unknown,
  audit: null as unknown,
  enable: vi.fn(async (_value: unknown) => ({ _tag: "Success" as const, value: undefined })),
  stop: vi.fn(async (_value: unknown) => ({ _tag: "Success" as const, value: undefined })),
  update: vi.fn(async (_value: unknown) => ({ _tag: "Success" as const, value: undefined })),
}));

vi.mock(import("../../state/beastMode"), async () => {
  const { Atom } = await import("effect/reactivity");
  const allowed = Atom.make(true);
  const command = (label: string) => ({ label, permissionAtom: () => allowed });
  return {
    beastModeEnvironment: {
      live: () =>
        Object.assign(
          Atom.make(() => null),
          { kind: "live" },
        ),
      audit: () =>
        Object.assign(
          Atom.make(() => null),
          { kind: "audit" },
        ),
      enable: command("enable"),
      stop: command("stop"),
      answerApproval: command("answer"),
      updateAllowedApps: command("update"),
    },
  } as never;
});
vi.mock(import("../../state/use-atom-command"), async (original) => ({
  ...(await original()),
  useAtomCommand: ((command: { readonly label: string }) =>
    command.label === "enable"
      ? state.enable
      : command.label === "stop"
        ? state.stop
        : state.update) as never,
}));
vi.mock(import("../../state/query"), async (original) => ({
  ...(await original()),
  useEnvironmentQuery: ((atom: { readonly kind?: string }) => ({
    data: atom.kind === "audit" ? state.audit : state.live,
    error: null,
    isPending: false,
    refresh: vi.fn(),
  })) as never,
}));
vi.mock(import("./SettingsScopeContext"), async (original) => ({
  ...(await original()),
  useSettingsScope: (() => ({
    connectedEnvironments: [{ environmentId, label: "Laptop" }],
  })) as never,
}));
vi.mock(import("./settingsLayout"), async (original) => ({
  ...(await original()),
  SettingsPageContainer: (({ children }: { children: ReactNode }) => children) as never,
  SettingsSection: (({ title, children }: { title: ReactNode; children: ReactNode }) => (
    <section>
      <h2>{title}</h2>
      {children}
    </section>
  )) as never,
  SettingsRow: (({
    title,
    description,
    control,
  }: {
    title: ReactNode;
    description?: ReactNode;
    control?: ReactNode;
  }) => (
    <div>
      <h3>{title}</h3>
      {description}
      {control}
    </div>
  )) as never,
}));
vi.mock(import("../ui/toast"), async (original) => {
  const actual = await original();
  return { ...actual, toastManager: { ...actual.toastManager, add: vi.fn() } };
});

import { BeastModeSettingsPanel } from "./BeastModeSettingsPanel";

const beastMode = (overrides: Partial<BeastModeState> = {}): BeastModeState => ({
  enabled: false,
  enabledAt: null,
  allowedApps: [],
  supported: true,
  platform: "win32",
  pendingApprovals: [],
  auditLogPath: "C:/ocean/beast-mode/audit.jsonl",
  lastAction: null,
  ...overrides,
});

const panel = () => (
  <RegistryProvider>
    <BeastModeSettingsPanel />
  </RegistryProvider>
);

const reset = (overrides: Partial<BeastModeState> = {}) => {
  state.live = beastMode(overrides);
  state.audit = { entries: [], total: 0 };
  state.enable.mockClear();
  state.stop.mockClear();
  state.update.mockClear();
};

it("explains what it allows, what always asks, the audit log and how to stop", async () => {
  reset();
  await using screen = await render(panel());

  await expect.element(screen.getByText(/can see your screen, move the mouse/)).toBeVisible();
  await expect
    .element(screen.getByText(/Deleting, paying, sending, changing system settings/))
    .toBeVisible();
  await expect.element(screen.getByText(/C:\/ocean\/beast-mode\/audit\.jsonl/)).toBeVisible();
  await expect.element(screen.getByText(/Press Stop in the red bar/)).toBeVisible();
  await expect.element(screen.getByText(/Ctrl\+Alt\+Shift\+Esc/)).toBeVisible();
});

it("cannot be enabled until the acknowledgment is checked", async () => {
  reset();
  await using screen = await render(panel());

  const enable = screen.getByRole("button", { name: "Enable Beast Mode" });
  await expect.element(enable).toBeDisabled();

  await userEvent.click(screen.getByRole("checkbox"));
  await expect.element(enable).toBeEnabled();
  expect(state.enable).not.toHaveBeenCalled();

  await userEvent.click(enable);
  await vi.waitFor(() =>
    expect(state.enable).toHaveBeenCalledWith({
      environmentId,
      input: { acknowledged: true },
    }),
  );
});

it("cannot be enabled where the computer cannot be driven", async () => {
  reset({ supported: false, platform: "plan9" });
  await using screen = await render(panel());

  await expect.element(screen.getByText(/Beast Mode cannot control plan9\./)).toBeVisible();
  await expect.element(screen.getByRole("checkbox")).toBeDisabled();
  await expect.element(screen.getByRole("button", { name: "Enable Beast Mode" })).toBeDisabled();
});

it("offers Stop instead of Enable while it is on", async () => {
  reset({ enabled: true, enabledAt: "2026-12-10T10:00:00.000Z" });
  await using screen = await render(panel());

  expect(screen.container.querySelector("[role=checkbox]")).toBeNull();
  await userEvent.click(screen.getByRole("button", { name: "Stop Beast Mode" }));
  await vi.waitFor(() => expect(state.stop).toHaveBeenCalledWith({ environmentId, input: {} }));
});

it("edits the allowed apps through the settings write", async () => {
  reset({ allowedApps: ["notepad"] });
  await using screen = await render(panel());

  await userEvent.type(screen.getByRole("textbox", { name: "App name or path" }), "chrome");
  await userEvent.click(screen.getByRole("button", { name: "Add" }));
  await vi.waitFor(() =>
    expect(state.update).toHaveBeenCalledWith({
      environmentId,
      input: { patch: { beastMode: { allowedApps: ["notepad", "chrome"] } } },
    }),
  );

  state.update.mockClear();
  await userEvent.click(screen.getByRole("button", { name: "Remove" }));
  await vi.waitFor(() =>
    expect(state.update).toHaveBeenCalledWith({
      environmentId,
      input: { patch: { beastMode: { allowedApps: [] } } },
    }),
  );
});

it("lists recent actions and shows typed text only as its length", async () => {
  reset();
  state.audit = {
    total: 2,
    entries: [
      {
        id: "a2",
        at: "2026-12-10T10:00:02.000Z",
        threadId: ThreadId.make("thread-1"),
        tool: "type",
        args: { length: 14 },
        intent: "edit",
        approval: "not_required",
        result: "ok",
      },
      {
        id: "a1",
        at: "2026-12-10T10:00:01.000Z",
        threadId: null,
        tool: "launch",
        args: { app: "regedit" },
        intent: "system",
        approval: "denied",
        result: "denied",
        detail: "approval_denied",
      },
    ],
  };
  await using screen = await render(panel());

  await expect.element(screen.getByText("Typed 14 characters")).toBeVisible();
  await expect.element(screen.getByText("Launched regedit")).toBeVisible();
  await expect.element(screen.getByText("Declined")).toBeVisible();
});
