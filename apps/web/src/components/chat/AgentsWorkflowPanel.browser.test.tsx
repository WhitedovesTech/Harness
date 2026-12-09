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
import "~/index.css";

const state = vi.hoisted(() => ({
  tree: null as unknown,
  openSideThread: vi.fn(),
  remoteOpen: vi.fn(),
  interrupt: vi.fn(async () => ({ _tag: "Success" })),
  projection: null as unknown,
  shell: null as unknown,
  allowed: true,
}));

vi.mock("../../state/entities", () => ({
  useAgentTree: () => state.tree,
  useQuietThreadProjection: () => state.projection,
  useThreadShell: () => state.shell,
}));
vi.mock("./agentMapPermissions", () => ({
  useEnvironmentScope: () => state.allowed,
  readEnvironmentScope: () => state.allowed,
}));
vi.mock("../../state/use-atom-command", () => ({ useAtomCommand: () => state.interrupt }));
vi.mock("../../state/environments", () => ({ useEnvironmentProviders: () => new Map() }));
vi.mock("../../hooks/useSettings", () => ({
  useEnvironmentSettings: () => DEFAULT_SERVER_SETTINGS,
}));
vi.mock("../../state/linkedThreadView", () => ({
  useLinkedThreadOpener: (_ref: unknown, remote: unknown) =>
    remote ? { mode: "linked", open: state.remoteOpen } : null,
}));
vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  useNavigate: () => vi.fn(),
}));
vi.mock("../../lib/sideChatPane", () => ({ openSideThread: state.openSideThread }));

import { AgentsWorkflowPanel } from "./AgentsWorkflowPanel";
import { useAgentMapRequest } from "./agentMapRequest";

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
  useAgentMapRequest.setState({ request: null });
  state.projection = null;
  state.shell = null;
  state.allowed = true;
  state.interrupt.mockClear();
  state.remoteOpen.mockClear();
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
    node({ key: "ask", title: "Ask", status: "waiting", waitingOn: "approval", threadId: null }),
    node({ key: "queue", title: "Queue", runtimeStatus: "pending" }),
    node({ key: "cancel", title: "Cancel", status: "stopped", runtimeStatus: "cancelled" }),
  ]);
  await using screen = await render(<AgentsWorkflowPanel threadRef={threadRef} />);

  await expect.element(screen.getByText("Ship the release")).toBeVisible();
  await expect.element(screen.getByText("Orchestrator")).toBeVisible();
  await expect.element(screen.getByText(/3 agents running/)).toBeVisible();
  await expect.element(screen.getByText("Compiling the router")).toBeVisible();
  await expect.element(screen.getByText("Starting", { exact: true })).toBeVisible();
  await expect.element(screen.getByText("Waiting for approval", { exact: true })).toBeVisible();
  await expect.element(screen.getByText("Failed", { exact: true })).toBeVisible();
  await expect.element(screen.getByText("Cancelled", { exact: true })).toBeVisible();
  // A task with no thread has nothing to open.
  expect(screen.getByRole("button", { name: "Open Ask chat" }).elements()).toHaveLength(0);

  await screen.getByRole("button", { name: "Running", exact: true }).click();
  await expect.element(screen.getByRole("button", { name: "Open Build chat" })).toBeVisible();
  expect(screen.getByRole("button", { name: "Open Plan chat" }).elements()).toHaveLength(0);

  await screen.getByRole("button", { name: "Done", exact: true }).click();
  await expect.element(screen.getByRole("button", { name: "Open Plan chat" })).toBeVisible();
  expect(screen.getByRole("button", { name: "Open Build chat" }).elements()).toHaveLength(0);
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
  await screen.getByRole("button", { name: "Open thread" }).click();
  expect(state.openSideThread).toHaveBeenCalled();
  await screen.getByRole("button", { name: "Expand map" }).click();
  await screen.getByTestId("agent-map").getByRole("button", { name: /child/ }).click();
  await screen.getByRole("button", { name: "Back to map" }).click();
  await expect.element(screen.getByTestId("agent-map")).toBeVisible();
});

it("opens a remote agent from its detail card", async () => {
  setTree([
    node({
      key: "remote",
      remote: {
        environmentId: EnvironmentId.make("other"),
        threadId: ThreadId.make("remote"),
        label: "Other",
      },
    }),
  ]);
  await using screen = await render(<AgentsWorkflowPanel threadRef={threadRef} />);
  await screen.getByRole("button", { name: "Expand map" }).click();
  await screen
    .getByTestId("agent-map")
    .getByRole("button", { name: /remote/ })
    .click();
  await screen.getByRole("button", { name: "Open thread" }).click();
  expect(state.remoteOpen).toHaveBeenCalledWith("primary");
});

it("shows prompt and tool calls and stops an agent when permitted", async () => {
  setTree([node({ key: "worker" })]);
  state.projection = {
    projection: {
      subagents: [
        {
          id: "worker",
          childThreadId: "worker",
          threadId: "root",
          prompt: "Investigate",
          startedAt: "now",
          status: "running",
          origin: "app_owned",
        },
      ],
      visibleTurnItems: [{ item: { id: "tool", type: "command_execution", input: "npm test" } }],
    },
  };
  await using screen = await render(<AgentsWorkflowPanel threadRef={threadRef} />);
  await screen.getByRole("button", { name: "Expand map" }).click();
  await screen
    .getByTestId("agent-map")
    .getByRole("button", { name: /worker/ })
    .click();
  await expect.element(screen.getByText("Investigate")).toBeVisible();
  await screen.getByText("Tool calls (1)").click();
  await expect.element(screen.getByText("npm test")).toBeVisible();
  await screen.getByRole("button", { name: "Stop" }).click();
  expect(state.interrupt).toHaveBeenCalledWith({
    environmentId,
    input: { threadId: "root", subagentId: "worker" },
  });
});

it("opens and stops background work and returns to an empty map", async () => {
  setTree([]);
  state.shell = {
    source: {
      pendingBackgroundTasks: [
        { taskId: "server", kind: "command", description: "Dev server", command: "npm start" },
      ],
    },
  };
  await using screen = await render(<AgentsWorkflowPanel threadRef={threadRef} />);
  await screen.getByRole("button", { name: "Expand map" }).click();
  const map = screen.getByTestId("agent-map");
  expect(map.element().querySelectorAll(".ms-8")).toHaveLength(0);
  await map.getByRole("button", { name: "Dev server" }).click();
  await expect.element(screen.getByText("npm start")).toBeVisible();
  await screen.getByRole("button", { name: "Stop" }).click();
  expect(state.interrupt).toHaveBeenCalledWith({
    environmentId,
    input: { threadId: threadRef.threadId },
  });
  state.allowed = false;
  await screen.rerender(<AgentsWorkflowPanel threadRef={threadRef} />);
  expect(screen.getByRole("button", { name: "Stop" }).elements()).toHaveLength(0);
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
