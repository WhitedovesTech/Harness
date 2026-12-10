import { render } from "../../../test/render";
import { RegistryProvider } from "@effect/atom-react";
import { EnvironmentId, ThreadId, type BeastModeState } from "@ocean/contracts";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";

const environmentId = EnvironmentId.make("env-1");

const state = vi.hoisted(() => ({
  live: null as unknown,
  stop: vi.fn(async () => ({ _tag: "Success" as const, value: undefined })),
  answer: vi.fn(async () => ({ _tag: "Success" as const, value: undefined })),
}));

vi.mock(import("../../state/beastMode"), async () => {
  const { Atom } = await import("effect/reactivity");
  return {
    beastModeEnvironment: {
      live: () => Atom.make(() => null),
      stop: { label: "stop" },
      answerApproval: { label: "answer" },
    },
  } as never;
});
vi.mock(import("../../state/use-atom-command"), async (original) => ({
  ...(await original()),
  useAtomCommand: ((command: { readonly label: string }) =>
    command.label === "stop" ? state.stop : state.answer) as never,
}));
vi.mock(import("../../state/query"), async (original) => ({
  ...(await original()),
  useEnvironmentQuery: (() => ({
    data: state.live,
    error: null,
    isPending: false,
    refresh: vi.fn(),
  })) as never,
}));
vi.mock(import("../../state/environments"), async (original) => ({
  ...(await original()),
  useEnvironments: (() => ({
    environments: [
      {
        environmentId,
        label: "Laptop",
        connection: { phase: "connected" },
        serverConfig: {},
      },
    ],
  })) as never,
  usePrimaryEnvironmentId: (() => environmentId) as never,
}));
vi.mock(import("../../state/entities"), async (original) => ({
  ...(await original()),
  useQuietThreadShell: (() => ({ title: "Tidy the downloads folder" })) as never,
}));
vi.mock(import("../ui/toast"), async (original) => {
  const actual = await original();
  return { ...actual, toastManager: { ...actual.toastManager, add: vi.fn() } };
});

import { BeastModeCoordinator } from "./BeastModeCoordinator";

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

const coordinator = () => (
  <RegistryProvider>
    <BeastModeCoordinator />
  </RegistryProvider>
);

const reset = (live: BeastModeState) => {
  state.live = live;
  state.stop.mockClear();
  state.answer.mockClear();
};

it("shows nothing while Beast Mode is off and nothing waits", async () => {
  reset(beastMode({}));
  await using screen = await render(coordinator());

  expect(screen.container.querySelector("[data-testid=beast-mode-banner]")).toBeNull();
  expect(screen.container.querySelector("[data-testid=beast-mode-approval]")).toBeNull();
});

it("shows an unmissable banner while it is on, and Stop calls the stop command", async () => {
  reset(beastMode({ enabled: true, enabledAt: "2026-12-10T10:00:00.000Z" }));
  await using screen = await render(coordinator());

  await expect
    .element(screen.getByText("Beast Mode is on: an agent can control this computer"))
    .toBeVisible();

  await userEvent.click(screen.getByRole("button", { name: "Stop Beast Mode" }));

  await vi.waitFor(() => expect(state.stop).toHaveBeenCalledWith({ environmentId, input: {} }));
});

it("asks about a waiting action with its thread, kind and summary, and Allow answers approve", async () => {
  reset(
    beastMode({
      enabled: true,
      pendingApprovals: [
        {
          id: "approval-1",
          threadId: ThreadId.make("thread-1"),
          tool: "click",
          intent: "delete",
          summary: "Click (20, 10) with the left button in explorer: Downloads",
          requestedAt: "2026-12-10T10:00:00.000Z",
        },
        {
          id: "approval-2",
          threadId: null,
          tool: "launch",
          intent: "system",
          summary: "Launch regedit",
          requestedAt: "2026-12-10T10:00:01.000Z",
        },
      ],
    }),
  );
  await using _screen = await render(coordinator());

  await expect.element(page.getByText("Allow an agent to do this?")).toBeVisible();
  await expect.element(page.getByText("Tidy the downloads folder")).toBeVisible();
  await expect.element(page.getByText("Delete", { exact: true })).toBeVisible();
  await expect
    .element(page.getByText("Click (20, 10) with the left button in explorer: Downloads"))
    .toBeVisible();
  await expect.element(page.getByText("1 more waiting")).toBeVisible();

  await userEvent.click(page.getByRole("button", { name: "Allow" }));

  await vi.waitFor(() =>
    expect(state.answer).toHaveBeenCalledWith({
      environmentId,
      input: { id: "approval-1", decision: "approve" },
    }),
  );
});

it("Deny answers deny", async () => {
  reset(
    beastMode({
      enabled: true,
      pendingApprovals: [
        {
          id: "approval-9",
          threadId: ThreadId.make("thread-1"),
          tool: "launch",
          intent: "pay",
          summary: "Launch checkout",
          requestedAt: "2026-12-10T10:00:00.000Z",
        },
      ],
    }),
  );
  await using _screen = await render(coordinator());

  await userEvent.click(page.getByRole("button", { name: "Deny" }));

  await vi.waitFor(() =>
    expect(state.answer).toHaveBeenCalledWith({
      environmentId,
      input: { id: "approval-9", decision: "deny" },
    }),
  );
});
