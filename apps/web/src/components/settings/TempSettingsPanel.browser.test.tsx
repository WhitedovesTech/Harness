import { render } from "../../../test/render";
import { RegistryProvider } from "@effect/atom-react";
import { EnvironmentId, TempItemId, ThreadId, type TempItem } from "@ocean/contracts";
import type { ReactNode } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";

const environmentId = EnvironmentId.make("env-1");

const state = vi.hoisted(() => ({
  items: [] as ReadonlyArray<TempItem>,
  keep: vi.fn(async () => ({ _tag: "Success" as const, value: undefined })),
  remove: vi.fn(async () => ({ _tag: "Success" as const, value: undefined })),
}));

vi.mock(import("../../state/temp"), async () => {
  const { Atom } = await import("effect/reactivity");
  const allowed = Atom.make(true);
  return {
    tempEnvironment: {
      list: () => Atom.make(() => null),
      keep: { label: "keep", permissionAtom: () => allowed },
      remove: { label: "remove", permissionAtom: () => allowed },
    },
  } as never;
});
vi.mock(import("../../state/use-atom-command"), async (original) => ({
  ...(await original()),
  useAtomCommand: ((command: { readonly label: string }) =>
    command.label === "keep" ? state.keep : state.remove) as never,
}));
vi.mock(import("../../state/query"), async (original) => ({
  ...(await original()),
  useEnvironmentQuery: (() => ({
    data: { items: state.items },
    error: null,
    isPending: false,
    refresh: vi.fn(),
  })) as never,
}));
vi.mock(import("../../state/entities"), async (original) => ({
  ...(await original()),
  useQuietThreadShell: (() => ({ title: "Fix login" })) as never,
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

import { TempSettingsPanel } from "./TempSettingsPanel";

function setup() {
  state.items = [
    {
      id: TempItemId.make("item-1"),
      name: "report.pdf",
      source: "agent download",
      path: "/tmp/ocean/temp/item-1",
      createdAt: "2026-12-01T10:00:00.000Z",
      sizeBytes: 1536,
      threadId: ThreadId.make("thread-1"),
      status: "unreviewed",
    },
    {
      id: TempItemId.make("item-2"),
      name: "notes.txt",
      source: "agent download",
      path: "/tmp/ocean/temp/item-2",
      createdAt: "2026-12-02T10:00:00.000Z",
      sizeBytes: 512,
      threadId: null,
      status: "kept",
    },
  ];
  state.keep.mockReset().mockResolvedValue({ _tag: "Success", value: undefined });
  state.remove.mockReset().mockResolvedValue({ _tag: "Success", value: undefined });
}

const panel = () => (
  <RegistryProvider>
    <TempSettingsPanel />
  </RegistryProvider>
);

it("lists temp items with their folder, size, session, and status", async () => {
  setup();
  await using screen = await render(panel());

  await expect.element(screen.getByText("report.pdf")).toBeVisible();
  await expect.element(screen.getByText("notes.txt")).toBeVisible();
  await expect.element(screen.getByText(/agent download/).first()).toBeVisible();
  await expect.element(screen.getByText(/1\.50 KB/)).toBeVisible();
  await expect.element(screen.getByText("/tmp/ocean/temp")).toBeVisible();
  await expect.element(screen.getByText("Unreviewed")).toBeVisible();
  await expect.element(screen.getByText("Kept")).toBeVisible();
  await expect.element(screen.getByRole("link", { name: "Fix login" })).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "Keep", exact: true })).toBeVisible();
});

it("keeps an unreviewed item when Keep is clicked", async () => {
  setup();
  await using screen = await render(panel());

  await userEvent.click(screen.getByRole("button", { name: "Keep", exact: true }));

  await vi.waitFor(() =>
    expect(state.keep).toHaveBeenCalledWith({
      environmentId,
      input: { id: TempItemId.make("item-1") },
    }),
  );
  expect(state.remove).not.toHaveBeenCalled();
});

it("only removes after confirming in the dialog", async () => {
  setup();
  await using screen = await render(panel());

  await userEvent.click(screen.getByRole("button", { name: "Remove", exact: true }).first());
  await expect.element(page.getByRole("alertdialog")).toBeVisible();
  await expect.element(page.getByText(/This deletes its files/)).toBeVisible();
  expect(state.remove).not.toHaveBeenCalled();

  await userEvent.click(
    page.getByRole("alertdialog").getByRole("button", { name: "Remove", exact: true }),
  );

  await vi.waitFor(() =>
    expect(state.remove).toHaveBeenCalledWith({
      environmentId,
      input: { id: TempItemId.make("item-1") },
    }),
  );
});

it("explains the temp folder when there are no items", async () => {
  setup();
  state.items = [];
  await using screen = await render(panel());

  expect(screen.container.textContent).toContain(
    "Agents put temporary downloads here and ask whether to keep them. Nothing is removed automatically.",
  );
});
