import { EnvironmentId, type OceanMcpServer } from "@ocean/contracts";
import { Atom } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { AppAtomRegistryProvider } from "../../rpc/atomRegistry";

const serversAtom = vi.hoisted(() => ({ current: null as unknown }));
const commands = vi.hoisted(() => ({ upsert: vi.fn(), remove: vi.fn() }));
const dialogs = vi.hoisted(() => ({ confirm: vi.fn() }));

vi.mock(import("../../state/server"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    serverEnvironment: {
      ...actual.serverEnvironment,
      oceanMcpServers: (() => serversAtom.current) as never,
      upsertOceanMcpServer: Object.assign(commands.upsert, {
        permissionAtom: () => Atom.make(true),
      }) as never,
      removeOceanMcpServer: commands.remove as never,
    },
  };
});
vi.mock(import("../../state/use-atom-command"), async (original) => ({
  ...(await original()),
  useAtomCommand: ((command: unknown) => command) as never,
}));
vi.mock(import("../../localApi"), async (original) => ({
  ...(await original()),
  ensureLocalApi: () => ({ dialogs }) as never,
}));

import { McpServersSettingsPanel } from "./McpServersSettingsPanel";

const environmentId = EnvironmentId.make("local");

const figma: OceanMcpServer = {
  name: "figma",
  transport: "http",
  url: "https://mcp.figma.test/mcp",
  args: [],
  envKeys: ["FIGMA_TOKEN", "FIGMA_TEAM"],
  enabled: true,
  builtIn: false,
  status: "online",
};
const obscura: OceanMcpServer = {
  name: "obscura",
  transport: "stdio",
  command: "obscura",
  args: ["mcp"],
  envKeys: [],
  enabled: true,
  builtIn: true,
  status: "local",
};

function setup(servers: ReadonlyArray<OceanMcpServer>) {
  serversAtom.current = Atom.make({ _tag: "Success", value: { servers } }).pipe(Atom.keepAlive);
  commands.upsert.mockReset().mockResolvedValue({ _tag: "Success" });
  commands.remove.mockReset().mockResolvedValue({ _tag: "Success" });
  dialogs.confirm.mockReset().mockResolvedValue(true);
}

it("shows each server with its status and environment key badges", async () => {
  setup([figma, obscura]);
  await using _screen = await render(
    <AppAtomRegistryProvider>
      <McpServersSettingsPanel environmentId={environmentId} />
    </AppAtomRegistryProvider>,
  );

  await expect.element(page.getByText("figma", { exact: true })).toBeVisible();
  await expect.element(page.getByText("Online", { exact: true })).toBeVisible();
  await expect.element(page.getByText("FIGMA_TOKEN", { exact: true })).toBeVisible();
  await expect.element(page.getByText("FIGMA_TEAM", { exact: true })).toBeVisible();
  await expect.element(page.getByText("obscura", { exact: true })).toBeVisible();
  await expect.element(page.getByText("Local command", { exact: true })).toBeVisible();
});

it("never offers to remove the built-in server", async () => {
  setup([figma, obscura]);
  await using _screen = await render(
    <AppAtomRegistryProvider>
      <McpServersSettingsPanel environmentId={environmentId} />
    </AppAtomRegistryProvider>,
  );

  await expect.element(page.getByRole("button", { name: "Remove figma" })).toBeVisible();
  await expect
    .element(page.getByRole("button", { name: "Remove obscura" }))
    .not.toBeInTheDocument();
});

it("asks before removing a server and only removes it once confirmed", async () => {
  setup([figma]);
  dialogs.confirm.mockResolvedValueOnce(false);
  await using _screen = await render(
    <AppAtomRegistryProvider>
      <McpServersSettingsPanel environmentId={environmentId} />
    </AppAtomRegistryProvider>,
  );

  await userEvent.click(page.getByRole("button", { name: "Remove figma" }));
  expect(dialogs.confirm).toHaveBeenCalledTimes(1);
  expect(dialogs.confirm).toHaveBeenCalledWith(
    "Remove MCP server figma? Coding agents will lose its tools.",
    { variant: "destructive" },
  );
  expect(commands.remove).not.toHaveBeenCalled();

  await userEvent.click(page.getByRole("button", { name: "Remove figma" }));
  await vi.waitFor(() =>
    expect(commands.remove).toHaveBeenCalledWith({
      environmentId,
      input: { name: "figma" },
    }),
  );
});

// Pointer clicks on the dialog's Save are intercepted by Base UI's inert layer in this harness, so submit from the keyboard.
async function submitDialog(title: string) {
  const save = page.getByRole("dialog", { name: title }).getByRole("button", { name: "Save" });
  (save.element() as HTMLButtonElement).focus();
  await userEvent.keyboard("{Enter}");
}

it("sends create from Add and update from Edit", async () => {
  setup([figma]);
  await using _screen = await render(
    <AppAtomRegistryProvider>
      <McpServersSettingsPanel environmentId={environmentId} />
    </AppAtomRegistryProvider>,
  );

  await userEvent.click(page.getByRole("button", { name: "Add server" }));
  await userEvent.fill(page.getByLabelText("Name"), "docs");
  await userEvent.fill(page.getByLabelText("URL"), "https://docs.test/mcp");
  await submitDialog("Add MCP server");
  await vi.waitFor(() =>
    expect(commands.upsert).toHaveBeenCalledWith({
      environmentId,
      input: expect.objectContaining({ mode: "create", name: "docs" }),
    }),
  );

  await userEvent.click(page.getByRole("button", { name: "Edit figma" }));
  await submitDialog("Edit MCP server");
  await vi.waitFor(() =>
    expect(commands.upsert).toHaveBeenLastCalledWith({
      environmentId,
      input: expect.objectContaining({ mode: "update", name: "figma" }),
    }),
  );
});
