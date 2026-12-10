import { RegistryProvider } from "@effect/atom-react";
import { EnvironmentId, ThreadId, type BeastModeState } from "@ocean/contracts";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import type { PopoutTarget } from "~/popout/popout.logic";

import "~/index.css";

const state = vi.hoisted(() => ({ live: null as unknown }));

vi.mock(import("~/state/beastMode"), async () => {
  const { Atom } = await import("effect/reactivity");
  return {
    beastModeEnvironment: {
      live: () => Atom.make(() => null),
      liveFrame: () => Atom.make(() => null),
    },
  } as never;
});
vi.mock(import("~/state/query"), async (original) => ({
  ...(await original()),
  useEnvironmentQuery: (() => ({
    data: state.live,
    error: null,
    isPending: false,
    refresh: vi.fn(),
  })) as never,
}));
vi.mock(import("~/state/entities"), async (original) => ({
  ...(await original()),
  useQuietThreadShell: (() => null) as never,
  useProject: (() => null) as never,
}));

import { PopoutPage } from "./PopoutPage";

const target = (overrides: Partial<PopoutTarget>): PopoutTarget => ({
  kind: "beast-mode",
  environmentId: EnvironmentId.make("env-1"),
  threadId: ThreadId.make("thread-1"),
  surfaceId: "beast-mode-live",
  resourceId: null,
  terminalIds: [],
  activeTerminalId: null,
  path: null,
  ...overrides,
});

const beastMode = (overrides: Partial<BeastModeState>): BeastModeState => ({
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

it("renders one tab on its own, titled for it, with a way back to the panel", async () => {
  state.live = beastMode({});
  await using screen = await render(
    <RegistryProvider>
      <PopoutPage target={target({})} />
    </RegistryProvider>,
  );

  await expect.element(screen.getByTestId("popout-page")).toBeVisible();
  await expect.element(screen.getByRole("heading", { name: "Beast Mode live" })).toBeVisible();
  await expect.element(page.getByRole("button", { name: "Return to side" })).toBeVisible();
  await expect
    .element(screen.getByText("Beast Mode is off. Nothing is captured until you turn it on."))
    .toBeVisible();
});

it("waits for the thread before it shows a tab that belongs to its project", async () => {
  state.live = beastMode({});
  await using screen = await render(
    <RegistryProvider>
      <PopoutPage target={target({ kind: "notebook", surfaceId: "notebook" })} />
    </RegistryProvider>,
  );

  await expect.element(screen.getByRole("heading", { name: "Notebook" })).toBeVisible();
  await expect.element(screen.getByText("Loading…")).toBeVisible();
});
