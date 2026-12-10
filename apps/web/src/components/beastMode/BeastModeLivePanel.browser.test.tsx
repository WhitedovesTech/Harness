import { RegistryProvider } from "@effect/atom-react";
import { EnvironmentId, type BeastModeState } from "@ocean/contracts";
import { expect, it, vi } from "vite-plus/test";

import { render } from "../../../test/render";

import "~/index.css";

const environmentId = EnvironmentId.make("env-1");

const state = vi.hoisted(() => ({
  live: null as unknown,
  frame: null as unknown,
  frameFailed: false,
  liveAtom: null as unknown,
  frameAtom: null as unknown,
  framesRequested: 0,
}));

vi.mock(import("../../state/beastMode"), async () => {
  const { Atom } = await import("effect/reactivity");
  state.liveAtom = Atom.make(() => null);
  state.frameAtom = Atom.make(() => null);
  return {
    beastModeEnvironment: {
      live: () => state.liveAtom,
      // Reading the atom is what asks the server for a frame, so counting here counts captures.
      liveFrame: () => {
        state.framesRequested += 1;
        return state.frameAtom;
      },
    },
  } as never;
});
vi.mock(import("../../state/query"), async (original) => ({
  ...(await original()),
  useEnvironmentQuery: ((atom: unknown) => ({
    data: atom === state.frameAtom ? state.frame : state.live,
    error: atom === state.frameAtom && state.frameFailed ? "denied" : null,
    isPending: false,
    refresh: vi.fn(),
  })) as never,
}));

import { BeastModeLivePanel } from "./BeastModeLivePanel";

const beastMode = (overrides: Partial<BeastModeState>): BeastModeState => ({
  enabled: true,
  enabledAt: "2026-12-10T10:00:00.000Z",
  allowedApps: [],
  supported: true,
  platform: "win32",
  pendingApprovals: [],
  auditLogPath: "C:/ocean/beast-mode/audit.jsonl",
  lastAction: null,
  ...overrides,
});

const clicked = {
  id: "a1",
  at: "2026-12-10T10:00:01.000Z",
  threadId: null,
  tool: "click" as const,
  args: { x: 20, y: 10 },
  approval: "not_required" as const,
  result: "ok" as const,
};

// A 1x1 PNG.
const PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";

const panel = (visible: boolean) => (
  <RegistryProvider>
    <BeastModeLivePanel environmentId={environmentId} visible={visible} />
  </RegistryProvider>
);

function reset() {
  state.frame = null;
  state.frameFailed = false;
  state.framesRequested = 0;
}

it("never asks for a frame while Beast Mode is off", async () => {
  reset();
  state.live = beastMode({ enabled: false });
  await using screen = await render(panel(true));

  await expect
    .element(screen.getByText("Beast Mode is off. Nothing is captured until you turn it on."))
    .toBeVisible();
  expect(state.framesRequested).toBe(0);
});

it("never asks for a frame while the tab is hidden", async () => {
  reset();
  state.live = beastMode({ lastAction: clicked });
  await using screen = await render(panel(false));

  await expect.element(screen.getByText("Paused while this tab is hidden.")).toBeVisible();
  expect(state.framesRequested).toBe(0);
});

it("shows the latest screenshot with a caption for the newest action", async () => {
  reset();
  state.live = beastMode({ lastAction: clicked });
  state.frame = { at: "2026-12-10T10:00:02.000Z", pngBase64: PNG, imageWidth: 1, imageHeight: 1 };
  await using screen = await render(panel(true));

  await expect
    .element(screen.getByRole("img"))
    .toHaveAttribute("src", `data:image/png;base64,${PNG}`);
  await expect.element(screen.getByText("Clicked at 20, 10")).toBeVisible();
  await expect.element(screen.getByText("Done", { exact: true })).toBeVisible();
  expect(state.framesRequested).toBeGreaterThan(0);
});

it("says so when this connection may not view the screen", async () => {
  reset();
  state.live = beastMode({});
  state.frameFailed = true;
  await using screen = await render(panel(true));

  await expect.element(screen.getByText("This connection cannot view the screen.")).toBeVisible();
  await expect.element(screen.getByText("No actions yet.")).toBeVisible();
});
