import type { AgentTree, AgentTreeNode } from "@ocean/client-runtime/state/thread-agent-tree";
import { countAgentTree } from "@ocean/client-runtime/state/thread-agent-tree";
import {
  DEFAULT_SERVER_SETTINGS,
  EnvironmentId,
  ProviderInstanceId,
  ThreadId,
} from "@ocean/contracts";
import { expect, it, vi } from "vite-plus/test";

import { render } from "../../../test/render";

const state = vi.hoisted(() => ({ tree: null as unknown, openSideThread: vi.fn() }));

vi.mock("../../state/entities", () => ({
  useAgentTree: () => state.tree,
  useQuietThreadProjection: () => null,
  useThreadShell: () => null,
}));
vi.mock("../../state/environments", () => ({ useEnvironmentProviders: () => new Map() }));
vi.mock("../../hooks/useSettings", () => ({
  useEnvironmentSettings: () => DEFAULT_SERVER_SETTINGS,
}));
vi.mock("../../state/linkedThreadView", () => ({ useLinkedThreadOpener: () => null }));
vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  useNavigate: () => vi.fn(),
}));
vi.mock("../../lib/sideChatPane", () => ({ openSideThread: state.openSideThread }));

import { AgentsWorkflowPanel } from "./AgentsWorkflowPanel";

const environmentId = EnvironmentId.make("env");
const threadRef = { environmentId, threadId: ThreadId.make("root") };

function node(overrides: Partial<AgentTreeNode> & { readonly key: string }): AgentTreeNode {
  return {
    threadId: ThreadId.make(overrides.key),
    depth: 1,
    title: overrides.key,
    status: "working",
    driver: null,
    providerInstanceId: ProviderInstanceId.make("codex"),
    model: "gpt-5.4",
    modelSelection: undefined,
    timing: null,
    activity: null,
    remote: null,
    startedBy: { kind: "agent", name: "Ship the release" },
    access: {
      projectId: null,
      runtimeMode: "full-access",
      interactionMode: "default",
      subagent: true,
      inherited: false,
    },
    location: { branch: null, worktreePath: null },
    waitingOn: null,
    ...overrides,
  };
}

function setTree(agents: ReadonlyArray<AgentTreeNode>) {
  const tree: AgentTree = {
    root: node({ key: "root", title: "Ship the release", depth: 0 }),
    agents,
    counts: countAgentTree(agents),
  };
  state.tree = tree;
}

it("lists the orchestrator, then its agents with status and latest activity, nested under parents", async () => {
  state.openSideThread.mockReset();
  setTree([
    node({ key: "plan", title: "Plan", status: "done", activity: "Wrote the plan" }),
    node({ key: "build", title: "Build", activity: "Compiling the router" }),
    node({ key: "lint", title: "Lint", depth: 2, status: "failed" }),
    node({ key: "ask", title: "Ask", status: "waiting", threadId: null }),
  ]);
  await using screen = await render(<AgentsWorkflowPanel threadRef={threadRef} />);

  await expect.element(screen.getByText("Ship the release")).toBeVisible();
  await expect.element(screen.getByText("Orchestrator")).toBeVisible();
  await expect.element(screen.getByText("1 working · 1 waiting · 1 done · 1 failed")).toBeVisible();
  await expect.element(screen.getByText("Compiling the router")).toBeVisible();
  await expect.element(screen.getByText("Failed", { exact: true })).toBeVisible();
  // A task with no thread has nothing to open.
  expect(screen.getByRole("button", { name: "Open Ask chat" }).elements()).toHaveLength(0);

  await screen.getByRole("button", { name: "Open Lint chat" }).click();
  expect(state.openSideThread).toHaveBeenCalledWith(
    expect.objectContaining({
      threadRef: { environmentId, threadId: "lint" },
      panelRef: threadRef,
    }),
  );
});

it("shows an empty state and pages long rosters", async () => {
  setTree([]);
  {
    await using screen = await render(<AgentsWorkflowPanel threadRef={threadRef} />);
    await expect.element(screen.getByText("No agents yet")).toBeVisible();
  }
  setTree(Array.from({ length: 45 }, (_, index) => node({ key: `agent-${index}` })));
  await using screen = await render(<AgentsWorkflowPanel threadRef={threadRef} />);
  expect(screen.getByRole("button", { name: /^Open agent-/ }).elements()).toHaveLength(40);
  await screen.getByRole("button", { name: "Show 5 more" }).click();
  expect(screen.getByRole("button", { name: /^Open agent-/ }).elements()).toHaveLength(45);
});

it("opens the map, drills into a nested agent, and returns to the map", async () => {
  setTree([node({ key: "parent" }), node({ key: "child", depth: 2 })]);
  await using screen = await render(<AgentsWorkflowPanel threadRef={threadRef} />);
  await screen.getByRole("button", { name: "Expand map" }).click();
  const map = screen.getByTestId("agent-map");
  await expect.element(map.getByText("parent")).toBeVisible();
  await map.getByRole("button", { name: /child/ }).click();
  await expect.element(screen.getByRole("button", { name: "Open thread" })).toBeVisible();
  await screen.getByRole("button", { name: "Back to map" }).click();
  await expect.element(screen.getByTestId("agent-map")).toBeVisible();
});

it("says who started each agent, where it runs, and why a waiting one is stuck", async () => {
  setTree([
    node({
      key: "build",
      title: "Build",
      startedBy: { kind: "agent", name: "Ship the release" },
      location: { branch: "agent/build", worktreePath: "/work/build" },
    }),
    node({
      key: "ask",
      title: "Ask",
      status: "waiting",
      waitingOn: "approval",
      startedBy: { kind: "user", name: null },
    }),
  ]);
  await using screen = await render(<AgentsWorkflowPanel threadRef={threadRef} />);
  await expect.element(screen.getByText("by Ship the release")).toBeVisible();
  await expect.element(screen.getByText("agent/build")).toBeVisible();
  await expect.element(screen.getByText("Waiting for approval")).toBeVisible();
  await expect.element(screen.getByText("by you")).toBeVisible();
});

it("shows an agent's permissions and MCP servers in its details", async () => {
  setTree([
    node({
      key: "review",
      title: "Review",
      access: {
        projectId: null,
        runtimeMode: "approval-required",
        interactionMode: "plan",
        subagent: true,
        inherited: false,
      },
    }),
  ]);
  await using screen = await render(<AgentsWorkflowPanel threadRef={threadRef} />);
  await screen.getByRole("button", { name: "Details for Review" }).click();
  const details = screen.getByTestId("agent-details");
  await expect.element(details.getByText("Supervised")).toBeVisible();
  await expect.element(details.getByText(/Plan mode/)).toBeVisible();
  await expect.element(details.getByText("Ocean")).toBeVisible();
  await expect.element(details.getByText("Pull requests")).toBeVisible();
  await expect.element(details.getByText(/Scoped to its task/)).toBeVisible();
});
