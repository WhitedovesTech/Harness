import { describe, expect, it } from "vite-plus/test";
import {
  NodeId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ThreadId,
  type OrchestrationV2Subagent,
} from "@ocean/contracts";
import * as DateTime from "effect/DateTime";

import {
  agentTreeBreakdown,
  agentTreeProviderInstances,
  agentTreeHeadline,
  agentTreeStatus,
  deriveAgentTree,
  type AgentTreeShell,
} from "./threadAgentTree.ts";

const at = (iso: string) => DateTime.makeUnsafe(iso);
const instance = ProviderInstanceId.make("codex");

function shell(
  id: string,
  overrides: Partial<Omit<AgentTreeShell, "id" | "lineage">> & {
    readonly parent?: string | null;
    readonly relationship?: "subagent" | "fork" | null;
  } = {},
): AgentTreeShell {
  const { parent = null, relationship = parent === null ? null : "subagent", ...rest } = overrides;
  return {
    id: ThreadId.make(id),
    title: id,
    projectId: ProjectId.make("project"),
    providerInstanceId: instance,
    modelSelection: { instanceId: instance, model: "gpt-5.4" },
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    createdBy: parent === null ? "user" : "agent",
    lineage: {
      parentThreadId: parent === null ? null : ThreadId.make(parent),
      relationshipToParent: relationship,
      rootThreadId: ThreadId.make("root"),
    },
    status: "idle",
    createdAt: at("2026-06-20T00:00:00.000Z"),
    latestRunId: null,
    latestRunStartedAt: null,
    latestRunCompletedAt: null,
    activityRunStatus: null,
    activityRunStartedAt: null,
    pendingRuntimeRequest: null,
    blockedOnThreadWait: false,
    latestVisibleMessage: null,
    lastError: null,
    ...rest,
  } as AgentTreeShell;
}

function subagent(
  id: string,
  overrides: Partial<Omit<OrchestrationV2Subagent, "id">> = {},
): OrchestrationV2Subagent {
  return {
    id: NodeId.make(id),
    threadId: ThreadId.make("root"),
    runId: null,
    parentNodeId: NodeId.make("node"),
    origin: "provider_native",
    createdBy: "agent",
    driver: ProviderDriverKind.make("claudeAgent"),
    providerInstanceId: ProviderInstanceId.make("claudeAgent"),
    providerThreadId: null,
    childThreadId: null,
    nativeTaskRef: null,
    prompt: `prompt ${id}`,
    title: id,
    model: "claude-sonnet",
    status: "running",
    result: null,
    startedAt: at("2026-06-20T00:00:00.000Z"),
    completedAt: null,
    updatedAt: at("2026-06-20T00:00:01.000Z"),
    ...overrides,
  } as OrchestrationV2Subagent;
}

const root = shell("root");

describe("agentTreeStatus", () => {
  it.each([
    ["running", "working"],
    ["pending", "working"],
    ["starting", "working"],
    ["waiting", "waiting"],
    ["completed", "done"],
    ["idle", "done"],
    ["failed", "failed"],
    ["cancelled", "stopped"],
    ["interrupted", "stopped"],
    ["rolled_back", "stopped"],
  ] as const)("reads %s as %s", (raw, expected) => {
    expect(agentTreeStatus(raw)).toBe(expected);
  });
});

describe("deriveAgentTree", () => {
  it("is empty for a thread with no agents", () => {
    const tree = deriveAgentTree({ root, shells: [root], subagents: [] });
    expect(tree.agents).toEqual([]);
    expect(tree.counts.total).toBe(0);
  });

  it("nests a sub-agent's own sub-agents under it, parents first", () => {
    const tree = deriveAgentTree({
      root,
      shells: [
        root,
        shell("grandchild", { parent: "child-a", createdAt: at("2026-06-20T00:00:03.000Z") }),
        shell("child-b", { parent: "root", createdAt: at("2026-06-20T00:00:02.000Z") }),
        shell("child-a", { parent: "root", createdAt: at("2026-06-20T00:00:01.000Z") }),
        shell("fork", { parent: "root", relationship: "fork" }),
      ],
      subagents: [],
    });
    expect(tree.agents.map((node) => [node.title, node.depth])).toEqual([
      ["child-a", 1],
      ["grandchild", 2],
      ["child-b", 1],
    ]);
  });

  it("does not loop on a lineage cycle", () => {
    const tree = deriveAgentTree({
      root,
      shells: [root, shell("a", { parent: "b" }), shell("b", { parent: "a" })],
      subagents: [],
    });
    expect(tree.agents).toEqual([]);
  });

  it("lets a live child thread decide status, with the thread's clock and last message", () => {
    const child = shell("child", {
      parent: "root",
      status: "running",
      activityRunStatus: "running",
      activityRunStartedAt: at("2026-06-20T00:00:05.000Z"),
      latestVisibleMessage: {
        role: "assistant",
        text: "Reading  the\nrouter",
      } as AgentTreeShell["latestVisibleMessage"],
    });
    const tree = deriveAgentTree({
      root,
      shells: [root, child],
      subagents: [
        subagent("task", {
          childThreadId: child.id,
          status: "completed",
          origin: "app_owned",
        }),
      ],
    });
    const [node] = tree.agents;
    expect(node).toMatchObject({
      threadId: "child",
      status: "working",
      activity: "Reading the router",
      timing: { status: "running", startedAt: "2026-06-20T00:00:05.000Z", completedAt: null },
    });
    expect(tree.agents).toHaveLength(1);
  });

  it("tells where each agent runs, with what access, and who started it", () => {
    const tree = deriveAgentTree({
      root: shell("root", { title: "Ship it", branch: "main" }),
      shells: [
        shell("root", { title: "Ship it", branch: "main" }),
        shell("child", {
          parent: "root",
          branch: "agent/feature",
          worktreePath: "/work/feature",
          runtimeMode: "approval-required",
          interactionMode: "plan",
        }),
        shell("step", {
          parent: "root",
          createdAt: at("2026-06-20T00:00:01.000Z"),
          workflowRun: {
            environmentId: "env",
            runId: "run",
            workflow: "release",
            step: "build",
          } as AgentTreeShell["workflowRun"],
        }),
      ],
      subagents: [subagent("native", { startedAt: at("2026-06-20T00:00:09.000Z") })],
    });
    const byTitle = Object.fromEntries(tree.agents.map((node) => [node.title, node]));
    expect(byTitle.child).toMatchObject({
      startedBy: { kind: "agent", name: "Ship it" },
      location: { branch: "agent/feature", worktreePath: "/work/feature" },
      access: { runtimeMode: "approval-required", interactionMode: "plan", subagent: true },
    });
    expect(byTitle.step?.startedBy).toEqual({ kind: "workflow", name: "release" });
    // A provider-native task has no thread, so it runs where and as the thread that started it.
    expect(byTitle.native).toMatchObject({
      startedBy: { kind: "agent", name: "Ship it" },
      location: { branch: "main" },
      access: { runtimeMode: "full-access", inherited: true },
    });
    expect(tree.root).toMatchObject({ startedBy: null, access: { subagent: false } });
  });

  it("marks a child that is stuck on a question or on another thread as waiting", () => {
    const tree = deriveAgentTree({
      root,
      shells: [
        root,
        shell("asks", {
          parent: "root",
          activityRunStatus: "running",
          pendingRuntimeRequest: {} as AgentTreeShell["pendingRuntimeRequest"],
        }),
        shell("blocked", {
          parent: "root",
          createdAt: at("2026-06-20T00:00:01.000Z"),
          activityRunStatus: "running",
          blockedOnThreadWait: true,
        }),
      ],
      subagents: [],
    });
    expect(tree.agents.map((node) => node.status)).toEqual(["waiting", "waiting"]);
    expect(tree.agents.map((node) => node.waitingOn)).toEqual(["approval", "thread"]);
    expect(tree.counts).toMatchObject({ waiting: 2, live: 2, total: 2 });
  });

  it("keeps provider-native tasks that have no thread, using the row's progress and result", () => {
    const tree = deriveAgentTree({
      root,
      shells: [root],
      subagents: [
        subagent("search", { progress: "Searching the repo" }),
        subagent("review", {
          status: "failed",
          result: "Tool crashed",
          startedAt: at("2026-06-20T00:00:02.000Z"),
          completedAt: at("2026-06-20T00:00:04.000Z"),
        }),
      ],
    });
    expect(tree.agents).toMatchObject([
      { threadId: null, status: "working", activity: "Searching the repo", driver: "claudeAgent" },
      {
        status: "failed",
        activity: "Tool crashed",
        timing: { startedAt: "2026-06-20T00:00:02.000Z", completedAt: "2026-06-20T00:00:04.000Z" },
      },
    ]);
  });

  it("puts a workflow's members under its coordinator, not beside it", () => {
    const coordinator = shell("coordinator", { parent: "root" });
    const member = shell("member", { parent: "root" });
    const tree = deriveAgentTree({
      root,
      shells: [root, coordinator, member],
      subagents: [
        subagent("flow", {
          childThreadId: coordinator.id,
          workflow: {
            phases: [],
            agents: [
              {
                index: 0,
                label: "Lint",
                state: "running",
                childThreadId: member.id,
                startedAt: Date.parse("2026-06-20T00:00:02.000Z"),
              },
            ],
          },
        }),
      ],
    });
    expect(tree.agents.map((node) => [node.title, node.depth])).toEqual([
      ["coordinator", 1],
      ["member", 2],
    ]);
  });

  it("shows a task run on a linked environment as a leaf that names where it runs", () => {
    const remote = {
      environmentId: "env-2",
      threadId: ThreadId.make("remote-thread"),
      label: "vps",
    } as never;
    const tree = deriveAgentTree({
      root,
      shells: [root],
      subagents: [subagent("far", { remoteChild: remote })],
    });
    expect(tree.agents[0]).toMatchObject({ threadId: "remote-thread", remote: { label: "vps" } });
  });
});

describe("agentTreeProviderInstances", () => {
  const node = (status: "working" | "done", id: string | null) => ({
    status,
    providerInstanceId: id === null ? null : ProviderInstanceId.make(id),
  });

  it("names the providers still working, once each, up to the limit", () => {
    expect(
      agentTreeProviderInstances(
        [node("done", "a"), node("working", "b"), node("working", "b"), node("working", "c")],
        1,
      ),
    ).toEqual(["b"]);
    expect(
      agentTreeProviderInstances(
        [node("working", "b"), node("working", null), node("working", "c")],
        3,
      ),
    ).toEqual(["b", "c"]);
  });

  it("falls back to every provider once nothing is working", () => {
    expect(agentTreeProviderInstances([node("done", "a"), node("done", "b")], 3)).toEqual([
      "a",
      "b",
    ]);
  });
});

describe("agent tree labels", () => {
  const counts = (partial: Partial<ReturnType<typeof counted>>) => ({ ...counted(), ...partial });
  const counted = () => ({
    working: 0,
    waiting: 0,
    done: 0,
    failed: 0,
    stopped: 0,
    total: 0,
    live: 0,
  });

  it("leads with what is running, then how the rest ended", () => {
    expect(agentTreeHeadline(counts({ working: 1, waiting: 1, live: 2, done: 3, total: 5 }))).toBe(
      "2 agents running · 3 done",
    );
    expect(agentTreeHeadline(counts({ working: 1, live: 1, total: 1 }))).toBe("1 agent running");
  });

  it("reads a finished roster without the running part", () => {
    expect(agentTreeHeadline(counts({ done: 2, failed: 1, total: 3 }))).toBe(
      "2 agents done · 1 failed",
    );
  });

  it("breaks the roster down by status", () => {
    expect(agentTreeBreakdown(counts({ working: 2, waiting: 1, done: 4, total: 7 }))).toBe(
      "2 working · 1 waiting · 4 done",
    );
  });
});
