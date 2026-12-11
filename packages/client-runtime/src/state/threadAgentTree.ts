import * as DateTime from "effect/DateTime";
import type {
  ModelSelection,
  OrchestrationV2RemoteTaskChild,
  OrchestrationV2Subagent,
  OrchestrationV2ThreadShell,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderInteractionMode,
  RuntimeMode,
  ThreadId,
} from "@ocean/contracts";
import { isOrchestrationV2WorkActive } from "@ocean/contracts";
import { copySorted } from "@ocean/shared/Array";
import { mFallback, msg } from "gt-i18n";
import type { MFunctionType } from "gt-i18n/types";

import { formatSubagentDisplayTitle, subagentDetailPreview } from "./subagentDisplay.ts";
import {
  projectedSubagentsToRuntime,
  type RuntimeSubagent,
  type RuntimeSubagentStatus,
} from "./subagentRuntime.ts";

/** What a user needs to know about an agent: is it busy, blocked on someone, or finished, and how. */
export type AgentTreeStatus = "working" | "waiting" | "done" | "failed" | "stopped";

/** Who started an agent: the user, another agent (named by its title), or a workflow step. */
export interface AgentTreeStarter {
  readonly kind: "user" | "agent" | "workflow";
  readonly name: string | null;
}

/** What the agent may do without asking, as set on its thread. */
export interface AgentTreeAccess {
  readonly projectId: ProjectId | null;
  readonly runtimeMode: RuntimeMode;
  readonly interactionMode: ProviderInteractionMode;
  /** True for a delegated agent, whose Ocean tools are scoped to the work it was given. */
  readonly subagent: boolean;
  /** A provider-native task has no thread of its own and runs under the access of the thread that started it. */
  readonly inherited: boolean;
}

/** Where an agent works on disk; null fields when it shares the project folder. */
export interface AgentTreeLocation {
  readonly branch: string | null;
  readonly worktreePath: string | null;
}

/** Why a waiting agent is stuck, so the user knows whether the next move is theirs. */
export type AgentTreeWaitReason = "approval" | "input" | "thread";

export interface AgentTreeNode {
  /** Unique within the tree; a task with no thread has no thread id to key on. */
  readonly key: string;
  /** The thread that holds its conversation, or null for a task that has none to open. */
  readonly threadId: ThreadId | null;
  readonly depth: number;
  readonly title: string;
  readonly status: AgentTreeStatus;
  readonly runtimeStatus?: RuntimeSubagentStatus | undefined;
  readonly driver: ProviderDriverKind | null;
  readonly providerInstanceId: ProviderInstanceId | null;
  readonly model: string | null;
  readonly modelSelection: ModelSelection | undefined;
  /** For `AgentElapsed`; null when the agent has not started. */
  readonly timing: {
    readonly status: RuntimeSubagentStatus;
    readonly startedAt: string | null;
    readonly completedAt: string | null;
  } | null;
  /** The latest thing it reported, on one line. */
  readonly activity: string | null;
  /** Set when the task runs on a linked environment, which holds its thread. */
  readonly remote: OrchestrationV2RemoteTaskChild | null;
  readonly startedBy: AgentTreeStarter | null;
  readonly access: AgentTreeAccess | null;
  readonly location: AgentTreeLocation | null;
  /** Set while `status` is waiting. */
  readonly waitingOn: AgentTreeWaitReason | null;
}

export interface AgentTreeCounts {
  readonly working: number;
  readonly waiting: number;
  readonly done: number;
  readonly failed: number;
  readonly stopped: number;
  readonly total: number;
  /** Agents still going: working or waiting. */
  readonly live: number;
}

export interface AgentTree {
  /** The orchestrator: the thread whose agents these are. */
  readonly root: AgentTreeNode;
  /** Every agent beneath the root, parents before their children, as a flat list with depths. */
  readonly agents: ReadonlyArray<AgentTreeNode>;
  readonly counts: AgentTreeCounts;
}

export type AgentTreeShell = Pick<
  OrchestrationV2ThreadShell,
  | "id"
  | "title"
  | "projectId"
  | "providerInstanceId"
  | "modelSelection"
  | "runtimeMode"
  | "interactionMode"
  | "branch"
  | "worktreePath"
  | "createdBy"
  | "workflowRun"
  | "delegatedFrom"
  | "lineage"
  | "status"
  | "createdAt"
  | "latestRunId"
  | "latestRunStartedAt"
  | "latestRunCompletedAt"
  | "activityRunStatus"
  | "activityRunStartedAt"
  | "pendingRuntimeRequest"
  | "blockedOnThreadWait"
  | "latestVisibleMessage"
  | "lastError"
>;

type AgentTreeSubagent = Pick<
  OrchestrationV2Subagent,
  | "id"
  | "title"
  | "prompt"
  | "model"
  | "modelSelection"
  | "status"
  | "progress"
  | "workflow"
  | "result"
  | "startedAt"
  | "completedAt"
  | "updatedAt"
  | "childThreadId"
  | "remoteChild"
  | "driver"
  | "providerInstanceId"
>;

const EMPTY_COUNTS: AgentTreeCounts = {
  working: 0,
  waiting: 0,
  done: 0,
  failed: 0,
  stopped: 0,
  total: 0,
  live: 0,
};

export function agentTreeStatus(raw: string | null | undefined): AgentTreeStatus {
  switch (raw) {
    case "pending":
    case "queued":
    case "preparing":
    case "starting":
    case "running":
      return "working";
    case "waiting":
      return "waiting";
    case "failed":
    case "error":
      return "failed";
    case "cancelled":
    case "interrupted":
    case "rolled_back":
      return "stopped";
    default:
      return "done";
  }
}

const isLiveStatus = (status: AgentTreeStatus) => status === "working" || status === "waiting";

const iso = (value: DateTime.Utc | null | undefined) =>
  value === null || value === undefined ? null : DateTime.formatIso(value);

const millis = (value: string | null) => (value === null ? 0 : Date.parse(value));

/** A child thread that is stuck on a question or on another thread is waiting, not working. */
function shellStatus(shell: AgentTreeShell): AgentTreeStatus {
  const status = agentTreeStatus(shell.activityRunStatus ?? shell.status);
  if (status !== "working") return status;
  return shell.pendingRuntimeRequest !== null || shell.blockedOnThreadWait === true
    ? "waiting"
    : status;
}

/**
 * The agent's own run is what the user watches, so a live child thread wins over the parent's
 * row, which can lag it; once the row has settled, the thread's final status stands.
 */
function subagentStatus(rowStatus: RuntimeSubagentStatus, shell: AgentTreeShell | undefined) {
  if (shell === undefined) return agentTreeStatus(rowStatus);
  if (shell.activityRunStatus != null) return shellStatus(shell);
  return shell.latestRunId !== null && !isOrchestrationV2WorkActive(rowStatus)
    ? shellStatus(shell)
    : agentTreeStatus(rowStatus);
}

function shellTiming(shell: AgentTreeShell, status: AgentTreeStatus) {
  const live = isLiveStatus(status);
  const startedAt = iso(live ? shell.activityRunStartedAt : shell.latestRunStartedAt);
  if (startedAt === null) return null;
  return {
    status: (live ? "running" : "completed") as RuntimeSubagentStatus,
    startedAt,
    completedAt: live ? null : iso(shell.latestRunCompletedAt),
  };
}

function shellActivity(shell: AgentTreeShell, status: AgentTreeStatus): string | null {
  const text =
    shell.latestVisibleMessage?.role === "assistant" ? shell.latestVisibleMessage.text : null;
  return subagentDetailPreview({
    status: isLiveStatus(status) ? "running" : "completed",
    progress: text,
    result: status === "failed" ? (shell.lastError ?? text) : text,
  });
}

function waitReason(shell: AgentTreeShell, status: AgentTreeStatus): AgentTreeWaitReason | null {
  if (status !== "waiting") return null;
  const request = shell.pendingRuntimeRequest;
  if (request !== null && request !== undefined) {
    return request.kind === "user_input" ? "input" : "approval";
  }
  return shell.blockedOnThreadWait === true ? "thread" : null;
}

function shellAccess(shell: AgentTreeShell, inherited: boolean): AgentTreeAccess {
  return {
    projectId: shell.projectId ?? null,
    runtimeMode: shell.runtimeMode,
    interactionMode: shell.interactionMode,
    subagent: shell.lineage.relationshipToParent === "subagent",
    inherited,
  };
}

function shellLocation(shell: AgentTreeShell): AgentTreeLocation {
  return { branch: shell.branch ?? null, worktreePath: shell.worktreePath ?? null };
}

function shellStarter(shell: AgentTreeShell, parentTitle: string | null): AgentTreeStarter {
  if (shell.workflowRun !== undefined)
    return { kind: "workflow", name: shell.workflowRun.workflow };
  if (shell.createdBy === "user") return { kind: "user", name: null };
  return { kind: "agent", name: shell.delegatedFrom?.title ?? parentTitle };
}

function runtimeNode(input: {
  readonly key: string;
  readonly depth: number;
  readonly agent: RuntimeSubagent;
  readonly shell: AgentTreeShell | undefined;
  readonly driver: ProviderDriverKind | null;
  readonly providerInstanceId: ProviderInstanceId | null;
  readonly modelSelection: ModelSelection | undefined;
  readonly remote: OrchestrationV2RemoteTaskChild | null;
  /** The thread the task runs under, whose access and folder a task with no thread of its own shares. */
  readonly owner: AgentTreeShell;
  readonly parentTitle: string | null;
}): AgentTreeNode {
  const { agent, shell } = input;
  const status = subagentStatus(agent.status, shell);
  return {
    key: input.key,
    threadId: (agent.childThreadId ?? input.remote?.threadId ?? null) as ThreadId | null,
    depth: input.depth,
    title: formatSubagentDisplayTitle(shell?.title ?? agent.title),
    status,
    runtimeStatus:
      shell?.activityRunStatus === "starting" || shell?.activityRunStatus === "preparing"
        ? "pending"
        : status === agentTreeStatus(agent.status)
          ? agent.status
          : undefined,
    driver: input.driver,
    providerInstanceId: shell?.providerInstanceId ?? input.providerInstanceId,
    model: agent.model ?? shell?.modelSelection.model ?? null,
    modelSelection: input.modelSelection ?? shell?.modelSelection,
    timing:
      shell !== undefined && shell.activityRunStatus != null
        ? shellTiming(shell, status)
        : agent.startedAt === null
          ? null
          : { status: agent.status, startedAt: agent.startedAt, completedAt: agent.completedAt },
    activity:
      subagentDetailPreview({
        status: agent.status,
        progress: agent.progress,
        result: agent.error ?? agent.result,
      }) ?? (shell === undefined ? null : shellActivity(shell, status)),
    remote: input.remote,
    startedBy:
      shell === undefined
        ? { kind: "agent", name: input.parentTitle }
        : shellStarter(shell, input.parentTitle),
    access: shellAccess(shell ?? input.owner, shell === undefined),
    location: shellLocation(shell ?? input.owner),
    waitingOn: shell === undefined ? null : waitReason(shell, status),
  };
}

function shellNode(input: {
  readonly depth: number;
  readonly shell: AgentTreeShell;
  readonly parentTitle: string | null;
}): AgentTreeNode {
  const { shell } = input;
  const status = shellStatus(shell);
  return {
    key: shell.id,
    threadId: shell.id,
    depth: input.depth,
    title: formatSubagentDisplayTitle(shell.title),
    status,
    runtimeStatus:
      shell.activityRunStatus === "starting" || shell.activityRunStatus === "preparing"
        ? "pending"
        : undefined,
    driver: null,
    providerInstanceId: shell.providerInstanceId,
    model: shell.modelSelection.model,
    modelSelection: shell.modelSelection,
    timing: shellTiming(shell, status),
    activity: shellActivity(shell, status),
    remote: null,
    startedBy:
      input.parentTitle === null && shell.lineage.parentThreadId === null
        ? null
        : shellStarter(shell, input.parentTitle),
    access: shellAccess(shell, false),
    location: shellLocation(shell),
    waitingOn: waitReason(shell, status),
  };
}

const sortKey = (shell: AgentTreeShell) => DateTime.toEpochMillis(shell.createdAt);

export function countAgentTree(
  agents: ReadonlyArray<Pick<AgentTreeNode, "status">>,
): AgentTreeCounts {
  if (agents.length === 0) return EMPTY_COUNTS;
  const counts = { working: 0, waiting: 0, done: 0, failed: 0, stopped: 0 };
  for (const agent of agents) counts[agent.status] += 1;
  return {
    ...counts,
    total: agents.length,
    live: counts.working + counts.waiting,
  };
}

/**
 * The thread and its agents as a tree. `shells` hold the subagent threads beneath it, at any depth;
 * `subagents` are the thread's own rows, which know what a shell does not (provider-native tasks
 * with no thread, workflow members, tasks run on a linked environment, progress text).
 */
export function deriveAgentTree(input: {
  readonly root: AgentTreeShell;
  readonly shells: ReadonlyArray<AgentTreeShell>;
  readonly subagents: ReadonlyArray<AgentTreeSubagent>;
}): AgentTree {
  const shellsById = new Map<ThreadId, AgentTreeShell>();
  const childrenByParent = new Map<ThreadId, AgentTreeShell[]>();
  for (const shell of input.shells) {
    shellsById.set(shell.id, shell);
    const parent = shell.lineage.parentThreadId;
    if (parent === null || shell.lineage.relationshipToParent !== "subagent") continue;
    const siblings = childrenByParent.get(parent);
    if (siblings === undefined) childrenByParent.set(parent, [shell]);
    else siblings.push(shell);
  }

  // A workflow's members belong under their coordinator even when their threads hang off the root.
  const rows = projectedSubagentsToRuntime(input.subagents);
  const subagentById = new Map(
    input.subagents.map((subagent) => [subagent.id as string, subagent]),
  );
  const memberOwner = new Map<string, string>();
  for (const row of rows) {
    if (row.kind === "workflow_agent" && row.childThreadId !== null && row.parentAgentId !== null) {
      memberOwner.set(row.childThreadId, row.parentAgentId);
    }
  }
  const rowsByParent = new Map<string | null, RuntimeSubagent[]>();
  for (const row of rows) {
    const parent = row.kind === "workflow_agent" ? row.parentAgentId : null;
    const siblings = rowsByParent.get(parent);
    if (siblings === undefined) rowsByParent.set(parent, [row]);
    else siblings.push(row);
  }

  const placed = new Set<string>([input.root.id]);
  const agents: AgentTreeNode[] = [];

  const titleOf = (threadId: ThreadId) => {
    const shell = threadId === input.root.id ? input.root : shellsById.get(threadId);
    return shell === undefined ? null : formatSubagentDisplayTitle(shell.title);
  };

  const placeShellChildren = (parentThreadId: ThreadId, depth: number, ownerKey: string | null) => {
    const children = copySorted(
      (childrenByParent.get(parentThreadId) ?? []).filter((shell) => {
        const owner = memberOwner.get(shell.id);
        return owner === undefined || owner === ownerKey;
      }),
      (left, right) => sortKey(left) - sortKey(right) || left.id.localeCompare(right.id),
    );
    for (const shell of children) {
      if (placed.has(shell.id)) continue;
      placed.add(shell.id);
      agents.push(shellNode({ depth, shell, parentTitle: titleOf(parentThreadId) }));
      placeShellChildren(shell.id, depth + 1, null);
    }
  };

  const placeRows = (parentRowId: string | null, depth: number, parentTitle: string | null) => {
    const children = copySorted(
      rowsByParent.get(parentRowId) ?? [],
      (left, right) =>
        millis(left.startedAt ?? left.firstSeenAt) - millis(right.startedAt ?? right.firstSeenAt) ||
        left.id.localeCompare(right.id),
    );
    for (const agent of children) {
      const threadId = (agent.childThreadId ?? null) as ThreadId | null;
      if (threadId !== null) {
        if (placed.has(threadId)) continue;
        placed.add(threadId);
      }
      const subagent =
        agent.kind === "workflow_agent"
          ? subagentById.get(agent.parentAgentId ?? "")
          : subagentById.get(agent.id);
      const shell = threadId === null ? undefined : shellsById.get(threadId);
      const node = runtimeNode({
        key: threadId ?? agent.id,
        depth,
        agent,
        shell,
        driver: subagent?.driver ?? null,
        providerInstanceId: subagent?.providerInstanceId ?? null,
        modelSelection: agent.kind === "workflow_agent" ? undefined : subagent?.modelSelection,
        remote: agent.kind === "workflow_agent" ? null : (subagent?.remoteChild ?? null),
        owner: input.root,
        parentTitle,
      });
      agents.push(node);
      placeRows(agent.id, depth + 1, node.title);
      if (threadId !== null) placeShellChildren(threadId, depth + 1, agent.id);
    }
  };

  // Rows first, so a thread that is both a row and a shell child shows what the row knows of it.
  placeRows(null, 1, titleOf(input.root.id));
  placeShellChildren(input.root.id, 1, null);

  const root = shellNode({ depth: 0, shell: input.root, parentTitle: null });
  return { root, agents, counts: countAgentTree(agents) };
}

/** The indicator's text: what is running, then how the rest ended. */
export function agentTreeHeadline(
  counts: AgentTreeCounts,
  resolve: MFunctionType = mFallback,
): string {
  const parts: string[] = [];
  if (counts.live > 0) {
    parts.push(
      resolve(
        msg("{count, plural, one {{count} agent running} other {{count} agents running}}", {
          count: counts.live,
        }),
      ),
    );
    if (counts.done > 0) parts.push(resolve(msg("{count} done", { count: counts.done })));
  } else if (counts.done > 0) {
    parts.push(
      resolve(
        msg("{count, plural, one {{count} agent done} other {{count} agents done}}", {
          count: counts.done,
        }),
      ),
    );
  }
  if (counts.failed > 0) parts.push(resolve(msg("{count} failed", { count: counts.failed })));
  if (counts.stopped > 0) parts.push(resolve(msg("{count} stopped", { count: counts.stopped })));
  return parts.join(" · ");
}

const BREAKDOWN_ORDER = ["working", "waiting", "done", "failed", "stopped"] as const;

/** The panel's summary: every status that has agents, with its count. */
export function agentTreeBreakdown(
  counts: AgentTreeCounts,
  resolve: MFunctionType = mFallback,
): string {
  const labels = {
    working: msg("{count} working"),
    waiting: msg("{count} waiting"),
    done: msg("{count} done"),
    failed: msg("{count} failed"),
    stopped: msg("{count} stopped"),
  };
  return BREAKDOWN_ORDER.filter((status) => counts[status] > 0)
    .map((status) => resolve(labels[status], { count: counts[status] }))
    .join(" · ");
}

/**
 * The providers behind the agents, for icons: those still going, or all of them once none are,
 * each once, in tree order.
 */
export function agentTreeProviderInstances(
  agents: ReadonlyArray<Pick<AgentTreeNode, "status" | "providerInstanceId">>,
  limit: number,
): ReadonlyArray<ProviderInstanceId> {
  const live = agents.filter((agent) => isLiveStatus(agent.status));
  const instances = new Set<ProviderInstanceId>();
  for (const agent of live.length > 0 ? live : agents) {
    if (agent.providerInstanceId !== null) instances.add(agent.providerInstanceId);
    if (instances.size === limit) break;
  }
  return [...instances];
}
