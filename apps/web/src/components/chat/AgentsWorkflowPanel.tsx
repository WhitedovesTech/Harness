import { scopeThreadRef, scopedThreadKey } from "@ocean/client-runtime/environment";
import type { SideThreadOpenIntent } from "@ocean/client-runtime/side-thread";
import { resolveSubagentMetadata } from "@ocean/client-runtime/state/subagent-display";
import {
  agentTreeBreakdown,
  type AgentTree,
  type AgentTreeNode,
  type AgentTreeStatus,
} from "@ocean/client-runtime/state/thread-agent-tree";
import {
  AuthOrchestrationOperateScope,
  type ScopedThreadRef,
  type ServerProvider,
} from "@ocean/contracts";
import { useNavigate } from "@tanstack/react-router";
import { msg, T, useGT, useMessages, Var } from "gt-react";
import { useState } from "react";

import { useSideThreadTrigger } from "../../hooks/useSideThreadTrigger";
import { cn } from "../../lib/utils";
import { openSideThread } from "../../lib/sideChatPane";
import { deriveProviderInstanceEntries, type ProviderInstanceEntry } from "../../providerInstances";
import { useEnvironmentProviders } from "../../state/environments";
import { useAgentTree, useQuietThreadProjection, useThreadShell } from "../../state/entities";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { readEnvironmentScope, useEnvironmentScope } from "./agentMapPermissions";
import { useLinkedThreadOpener } from "../../state/linkedThreadView";
import { buildThreadRouteParams } from "../../threadRoutes";
import { Button } from "../ui/button";
import { Dialog, DialogHeader, DialogPopup, DialogTitle } from "../ui/dialog";
import { toastManager } from "../ui/toast";
import { AgentDetailsPopover } from "./AgentDetailsPopover";
import { openAgentMap, useAgentMapRequest } from "./agentMapRequest";
import { AgentElapsed } from "./AgentElapsed";
import { ThreadRelationshipIcon, threadRelationshipStatusLabel } from "./ThreadRelationshipIcon";

const INITIAL_AGENT_COUNT = 40;
const AGENT_PAGE_COUNT = 40;

/** The raw status `ThreadRelationshipIcon` and its labels already know each state by. */
const RAW_STATUS: Record<AgentTreeStatus, string> = {
  working: "running",
  waiting: "waiting",
  done: "completed",
  failed: "failed",
  stopped: "interrupted",
};

const ORCHESTRATOR_LABEL = msg("Orchestrator");

type MapBranch = { node: AgentTreeNode; children: MapBranch[] };

function mapBranches(agents: ReadonlyArray<AgentTreeNode>) {
  const roots: MapBranch[] = [];
  const stack: MapBranch[] = [];
  for (const node of agents) {
    const branch = { node, children: [] };
    while (stack.length > 0 && stack[stack.length - 1]!.node.depth >= node.depth) stack.pop();
    const parent = stack[stack.length - 1];
    (parent ? parent.children : roots).push(branch);
    stack.push(branch);
  }
  return roots;
}

function MapBranches(props: {
  branches: MapBranch[];
  onSelect: (node: AgentTreeNode) => void;
  providers: ReadonlyArray<ServerProvider> | undefined;
  providerEntries: ReadonlyArray<ProviderInstanceEntry>;
}) {
  return (
    <div className="relative ms-8 flex flex-col gap-2 before:absolute before:start-[-32px] before:top-1/2 before:h-px before:w-4 before:bg-border">
      {props.branches.map((branch) => (
        <div
          key={branch.node.key}
          className="relative flex items-center before:absolute before:start-[-16px] before:top-1/2 before:h-px before:w-4 before:bg-border after:absolute after:inset-y-0 after:start-[-16px] after:w-px after:bg-border first:after:top-1/2 last:after:bottom-1/2 only:after:hidden"
        >
          <button
            type="button"
            onClick={() => props.onSelect(branch.node)}
            className="flex w-[300px] shrink-0 items-center gap-2 rounded-lg border border-border bg-card p-2 text-start hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring"
          >
            <AgentRowBody
              node={{ ...branch.node, depth: 0 }}
              providers={props.providers}
              providerEntries={props.providerEntries}
            />
          </button>
          {branch.children.length > 0 ? (
            <MapBranches {...props} branches={branch.children} />
          ) : null}
        </div>
      ))}
    </div>
  );
}

function AgentMap(props: {
  tree: AgentTree;
  threadRef: ScopedThreadRef;
  providers: ReadonlyArray<ServerProvider> | undefined;
  providerEntries: ReadonlyArray<ProviderInstanceEntry>;
  openThread: (node: AgentTreeNode, intent: SideThreadOpenIntent) => void;
}) {
  const request = useAgentMapRequest((state) => state.request);
  const current = request?.threadKey === scopedThreadKey(props.threadRef) ? request : null;
  const open = current !== null;
  const selectedKey = current?.agentKey ?? null;
  const setSelectedKey = (agentKey: string | null) => openAgentMap(props.threadRef, agentKey);
  const setOpen = (value: boolean) => {
    if (!value) useAgentMapRequest.setState({ request: null });
  };
  const projection = useQuietThreadProjection(props.threadRef)?.projection;
  const shell = useThreadShell(props.threadRef)?.source;
  const interrupt = useAtomCommand(threadEnvironment.interruptTurn);
  const canOperate = useEnvironmentScope(
    props.threadRef.environmentId,
    AuthOrchestrationOperateScope,
  );
  const gt = useGT();
  const [stopping, setStopping] = useState(false);
  const requestedAgent = projection?.subagents.find((entry) => entry.id === selectedKey);
  const selected = [props.tree.root, ...props.tree.agents].find(
    (node) =>
      node.key === selectedKey ||
      (requestedAgent?.childThreadId != null && node.threadId === requestedAgent.childThreadId),
  );
  const remoteOpener = useLinkedThreadOpener(
    props.threadRef,
    selected?.remote ?? undefined,
    selected?.title ?? null,
  );
  const selectedTask = shell?.pendingBackgroundTasks?.find(
    (task) => selectedKey === `bg:${task.taskId}` && task.kind !== "subagent",
  );
  const agent = projection?.subagents.find(
    (entry) =>
      entry.id === selectedKey ||
      (selected?.threadId != null && entry.childThreadId === selected.threadId),
  );
  const childRef =
    selected?.threadId && !selected.remote
      ? scopeThreadRef(props.threadRef.environmentId, selected.threadId)
      : null;
  const childProjection = useQuietThreadProjection(childRef)?.projection;
  const tools =
    childProjection?.visibleTurnItems.filter(
      ({ item }) => item.type === "command_execution" || item.type === "dynamic_tool",
    ) ?? [];
  const canStop =
    canOperate &&
    agent &&
    agent.startedAt &&
    ["pending", "running", "waiting"].includes(agent.status) &&
    (agent.origin === "app_owned" ||
      (agent.driver === "claudeAgent" &&
        agent.runId != null &&
        agent.nativeTaskRef?.strength === "strong" &&
        agent.nativeTaskRef.nativeId !== null));
  const { modelLabel } = useAgentModelLabel(selected ?? props.tree.root, props.providers);
  const branches = mapBranches(props.tree.agents);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <Button
        variant="ghost"
        size="sm"
        onClick={() => {
          openAgentMap(props.threadRef);
        }}
      >
        <T>Expand map</T>
      </Button>
      <DialogPopup
        className={selected || selectedTask ? "w-full max-w-[520px]" : "w-full max-w-[1200px]"}
      >
        <DialogHeader>
          <DialogTitle>
            {selected ? (
              selected.title
            ) : selectedTask ? (
              (selectedTask.description ?? selectedTask.command ?? selectedTask.taskId)
            ) : (
              <T>Agent map</T>
            )}
          </DialogTitle>
        </DialogHeader>
        {selected ? (
          <div className="max-h-[75vh] space-y-4 overflow-auto p-6 pt-1">
            <Button variant="ghost" size="sm" onClick={() => setSelectedKey(null)}>
              <T>Back to map</T>
            </Button>
            <div className="flex items-center gap-2">
              <AgentRowBody
                node={{ ...selected, depth: 0 }}
                providers={props.providers}
                providerEntries={props.providerEntries}
              />
              <AgentDetailsPopover
                node={selected}
                environmentId={props.threadRef.environmentId}
                modelLabel={modelLabel}
                orchestrator={selected.key === props.tree.root.key}
              />
            </div>
            {agent?.prompt ? (
              <details open={selected.status === "working"}>
                <summary className="cursor-pointer text-sm font-medium">
                  <T>Prompt</T>
                </summary>
                <pre className="mt-2 whitespace-pre-wrap break-words rounded-md border border-border p-3 text-xs">
                  {agent.prompt}
                </pre>
              </details>
            ) : null}
            {tools.length > 0 ? (
              <details>
                <summary className="cursor-pointer text-sm font-medium">
                  <T>
                    Tool calls (<Var>{tools.length}</Var>)
                  </T>
                </summary>
                <ul className="mt-2 space-y-1 text-xs text-muted-foreground">
                  {tools.map(({ item }) => (
                    <li key={item.id}>
                      {item.type === "command_execution"
                        ? item.input
                        : item.type === "dynamic_tool"
                          ? item.toolName
                          : null}
                    </li>
                  ))}
                </ul>
              </details>
            ) : null}
            <div className="flex flex-wrap items-center gap-2">
              {(selected.remote ? remoteOpener !== null : selected.threadId !== null) ? (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    if (selected.remote) remoteOpener?.open("primary");
                    else props.openThread(selected, "primary");
                    setOpen(false);
                  }}
                >
                  <T>Open thread</T>
                </Button>
              ) : null}
              {canStop ? (
                <Button
                  variant="outline"
                  size="sm"
                  disabled={stopping}
                  onClick={async () => {
                    if (
                      !readEnvironmentScope(
                        props.threadRef.environmentId,
                        AuthOrchestrationOperateScope,
                      )
                    )
                      return;
                    setStopping(true);
                    const result = await interrupt({
                      environmentId: props.threadRef.environmentId,
                      input: { threadId: agent.threadId, subagentId: agent.id },
                    });
                    setStopping(false);
                    if (result._tag === "Failure")
                      toastManager.add({ type: "error", title: gt("Could not stop subagent") });
                  }}
                >
                  <T>Stop</T>
                </Button>
              ) : null}
            </div>
          </div>
        ) : selectedTask ? (
          <div className="max-h-[75vh] space-y-4 overflow-auto p-6 pt-1">
            <Button variant="ghost" size="sm" onClick={() => setSelectedKey(null)}>
              <T>Back to map</T>
            </Button>
            <p className="text-sm">{selectedTask.description}</p>
            {selectedTask.command ? (
              <pre className="whitespace-pre-wrap break-words rounded-md border border-border p-3 text-xs">
                {selectedTask.command}
              </pre>
            ) : null}
            <p className="text-xs text-muted-foreground">
              {selectedTask.kind} · {selectedTask.taskId}
            </p>
            {canOperate ? (
              <Button
                variant="outline"
                size="sm"
                disabled={stopping}
                onClick={async () => {
                  if (
                    !readEnvironmentScope(
                      props.threadRef.environmentId,
                      AuthOrchestrationOperateScope,
                    )
                  )
                    return;
                  setStopping(true);
                  const result = await interrupt({
                    environmentId: props.threadRef.environmentId,
                    input: { threadId: props.threadRef.threadId },
                  });
                  setStopping(false);
                  if (result._tag === "Failure")
                    toastManager.add({
                      type: "error",
                      title: gt("Could not stop background work"),
                    });
                }}
              >
                <T>Stop</T>
              </Button>
            ) : null}
          </div>
        ) : (
          <div className="max-h-[75vh] overflow-auto p-6 pt-1" data-testid="agent-map">
            <div className="flex w-max min-w-full items-center">
              <button
                type="button"
                onClick={() => setSelectedKey(props.tree.root.key)}
                className="sticky start-0 z-10 flex w-[320px] max-sm:static shrink-0 items-center gap-2 rounded-lg border border-border bg-card p-2 text-start hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring"
              >
                <AgentRowBody
                  node={props.tree.root}
                  providers={props.providers}
                  providerEntries={props.providerEntries}
                  orchestrator
                />
              </button>
              {branches.length > 0 ? (
                <MapBranches
                  branches={branches}
                  onSelect={(node) => setSelectedKey(node.key)}
                  providers={props.providers}
                  providerEntries={props.providerEntries}
                />
              ) : null}
            </div>
            {shell?.pendingBackgroundTasks?.filter((task) => task.kind !== "subagent").length ? (
              <section className="mt-4 space-y-2">
                <h3 className="text-sm font-medium">
                  <T>Background tasks</T>
                </h3>
                {shell.pendingBackgroundTasks
                  .filter((task) => task.kind !== "subagent")
                  .map((task) => (
                    <button
                      type="button"
                      key={task.taskId}
                      onClick={() => setSelectedKey(`bg:${task.taskId}`)}
                      className="block w-[300px] max-w-full rounded-lg border border-border p-2 text-start text-xs hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring"
                    >
                      {task.description ?? task.command ?? task.taskId}
                    </button>
                  ))}
              </section>
            ) : null}
          </div>
        )}
      </DialogPopup>
    </Dialog>
  );
}

function statusTextClass(status: AgentTreeStatus) {
  if (status === "failed") return "text-destructive";
  if (status === "waiting") return "text-warning";
  return "text-muted-foreground";
}

/** One level of indentation: a guide line, so nesting reads at a glance and rows keep their height. */
function IndentGuides({ depth }: { readonly depth: number }) {
  return Array.from({ length: depth }, (_, level) => (
    <span
      key={level}
      aria-hidden
      className="ms-2 me-1 w-2 shrink-0 self-stretch border-s border-border/70"
    />
  ));
}

function useAgentModelLabel(
  node: AgentTreeNode,
  providers: ReadonlyArray<ServerProvider> | undefined,
) {
  const m = useMessages();
  const provider = providers?.find((entry) => entry.instanceId === node.providerInstanceId);
  const { modelLabel } = resolveSubagentMetadata(
    { model: node.model, modelSelection: node.modelSelection, provider },
    m,
  );
  return { provider, modelLabel };
}

function startedByLabel(node: AgentTreeNode, m: ReturnType<typeof useMessages>) {
  const { startedBy } = node;
  if (startedBy === null) return null;
  if (startedBy.kind === "user") return m(msg("by you"));
  return startedBy.name === null ? null : m(msg("by {name}", { name: startedBy.name }));
}

function waitingLabel(node: AgentTreeNode, m: ReturnType<typeof useMessages>) {
  switch (node.waitingOn) {
    case "approval":
      return m(msg("Waiting for approval"));
    case "input":
      return m(msg("Waiting for your answer"));
    case "thread":
      return m(msg("Waiting on another agent"));
    default:
      return null;
  }
}

function AgentRowBody(props: {
  readonly node: AgentTreeNode;
  readonly providers: ReadonlyArray<ServerProvider> | undefined;
  readonly providerEntries: ReadonlyArray<ProviderInstanceEntry>;
  readonly orchestrator?: boolean;
}) {
  const { node } = props;
  const m = useMessages();
  const { provider, modelLabel } = useAgentModelLabel(node, props.providers);
  const status = RAW_STATUS[node.status];
  const startedBy = props.orchestrator ? null : startedByLabel(node, m);
  const where = node.location?.worktreePath ? node.location.branch : null;
  return (
    <>
      <IndentGuides depth={node.depth} />
      <span className="mt-0.5 self-start">
        <ThreadRelationshipIcon
          driver={provider?.driver ?? node.driver ?? undefined}
          provider={provider}
          providerEntries={props.providerEntries}
          status={status}
        />
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="flex min-w-0 items-baseline gap-2">
          <span className="min-w-0 flex-1 truncate text-sm font-medium leading-4 text-foreground/90">
            {node.title}
          </span>
          {props.orchestrator ? (
            <span className="shrink-0 text-2xs text-muted-foreground">{m(ORCHESTRATOR_LABEL)}</span>
          ) : (
            <>
              <span className={cn("shrink-0 text-2xs", statusTextClass(node.status))}>
                {waitingLabel(node, m) ?? threadRelationshipStatusLabel(status, m)}
              </span>
              {node.timing ? (
                <span className="shrink-0 text-2xs tabular-nums text-muted-foreground empty:hidden">
                  <AgentElapsed agent={node.timing} compact />
                </span>
              ) : null}
            </>
          )}
        </span>
        <span className="flex min-w-0 items-baseline gap-1.5 text-2xs text-muted-foreground">
          <span className="shrink-0">{modelLabel}</span>
          {startedBy ? <span className="min-w-0 truncate">{startedBy}</span> : null}
          {node.remote ? (
            <span className="shrink-0">
              <T>
                on <Var>{node.remote.label}</Var>
              </T>
            </span>
          ) : null}
          {where ? <span className="min-w-0 truncate">{where}</span> : null}
        </span>
        {node.activity ? (
          <span className="min-w-0 truncate text-2xs text-muted-foreground/70">
            {node.activity}
          </span>
        ) : null}
      </span>
    </>
  );
}

const ROW_CLASS =
  "flex min-w-0 flex-1 items-center gap-2 rounded-lg py-1.5 pe-1.5 ps-1 text-start outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring";

function AgentRow(props: {
  readonly environmentId: ScopedThreadRef["environmentId"];
  readonly node: AgentTreeNode;
  readonly providers: ReadonlyArray<ServerProvider> | undefined;
  readonly providerEntries: ReadonlyArray<ProviderInstanceEntry>;
  readonly onOpen: ((intent: SideThreadOpenIntent) => void) | null;
  /** The thread opens in a panel tab; false for one that can only open on the main screen. */
  readonly panel?: boolean;
}) {
  const gt = useGT();
  const trigger = useSideThreadTrigger();
  const { onOpen } = props;
  const { modelLabel } = useAgentModelLabel(props.node, props.providers);
  const body = (
    <AgentRowBody
      node={props.node}
      providers={props.providers}
      providerEntries={props.providerEntries}
    />
  );
  return (
    <li data-agent-status={props.node.status} className="flex min-w-0 items-center pe-1">
      {onOpen === null ? (
        <div className={cn(ROW_CLASS, "opacity-80")}>{body}</div>
      ) : (
        <button
          type="button"
          aria-label={gt("Open {title} chat", { title: props.node.title })}
          className={cn(ROW_CLASS, "cursor-pointer hover:bg-foreground/5")}
          {...trigger(onOpen, props.panel === false ? { panel: false } : undefined)}
        >
          {body}
        </button>
      )}
      <AgentDetailsPopover
        node={props.node}
        environmentId={props.environmentId}
        modelLabel={modelLabel}
      />
    </li>
  );
}

/** A task run on a linked environment opens there, so its opener is a hook of its own. */
function RemoteAgentRow(props: {
  readonly environmentId: ScopedThreadRef["environmentId"];
  readonly node: AgentTreeNode;
  readonly panelRef: ScopedThreadRef;
  readonly providers: ReadonlyArray<ServerProvider> | undefined;
  readonly providerEntries: ReadonlyArray<ProviderInstanceEntry>;
}) {
  const opener = useLinkedThreadOpener(
    props.panelRef,
    props.node.remote ?? undefined,
    props.node.title,
  );
  return (
    <AgentRow
      environmentId={props.environmentId}
      node={props.node}
      providers={props.providers}
      providerEntries={props.providerEntries}
      onOpen={opener?.open ?? null}
      panel={opener?.mode === "linked"}
    />
  );
}

function OrchestratorHeader(props: {
  readonly root: AgentTreeNode;
  readonly counts: AgentTree["counts"];
  readonly environmentId: ScopedThreadRef["environmentId"];
  readonly providers: ReadonlyArray<ServerProvider> | undefined;
  readonly providerEntries: ReadonlyArray<ProviderInstanceEntry>;
}) {
  const m = useMessages();
  const { modelLabel } = useAgentModelLabel(props.root, props.providers);
  return (
    <div className="shrink-0 border-b border-border px-3 py-2">
      <div className="flex min-w-0 items-center gap-2 ps-1">
        <AgentRowBody
          node={props.root}
          providers={props.providers}
          providerEntries={props.providerEntries}
          orchestrator
        />
        <AgentDetailsPopover
          node={props.root}
          environmentId={props.environmentId}
          modelLabel={modelLabel}
          orchestrator
        />
      </div>
      {props.counts.total > 0 ? (
        <p className="mt-1 ps-6 text-2xs text-muted-foreground" role="status">
          {agentTreeBreakdown(props.counts, m)}
        </p>
      ) : null}
    </div>
  );
}

/**
 * The workflow view: the thread as the orchestrator at the top, its agents beneath it with their
 * sub-agents indented under them. A row opens that agent's own conversation as a tab.
 */
export function AgentsWorkflowPanel(props: { readonly threadRef: ScopedThreadRef }) {
  const { threadRef } = props;
  const gt = useGT();
  const navigate = useNavigate();
  const tree = useAgentTree(threadRef);
  const providers = useEnvironmentProviders().get(threadRef.environmentId);
  const providerEntries = deriveProviderInstanceEntries(providers ?? []);
  const [visibleCount, setVisibleCount] = useState(INITIAL_AGENT_COUNT);
  if (tree === null) return null;
  const { root, agents, counts } = tree;
  const visible = agents.slice(0, visibleCount);
  const hidden = agents.length - visible.length;
  const openThread = (node: AgentTreeNode, intent: SideThreadOpenIntent) => {
    if (node.threadId === null) return;
    openSideThread({
      threadRef: scopeThreadRef(threadRef.environmentId, node.threadId),
      panelRef: threadRef,
      intent,
      navigate: (target) =>
        void navigate({ to: "/$environmentId/$threadId", params: buildThreadRouteParams(target) }),
    });
  };
  return (
    <section
      aria-label={gt("Agents")}
      data-testid="agents-workflow-panel"
      className="flex h-full min-h-0 flex-col"
    >
      <OrchestratorHeader
        root={root}
        counts={counts}
        environmentId={threadRef.environmentId}
        providers={providers}
        providerEntries={providerEntries}
      />
      <div className="flex justify-end px-2">
        <AgentMap
          tree={tree}
          threadRef={threadRef}
          providers={providers}
          providerEntries={providerEntries}
          openThread={openThread}
        />
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto p-1.5">
        {agents.length === 0 ? (
          <p className="px-2.5 py-1.5 text-2xs text-muted-foreground/70">
            <T>No agents yet</T>
          </p>
        ) : (
          <ul aria-label={gt("Agents")} className="m-0 list-none p-0">
            {visible.map((node) =>
              node.remote ? (
                <RemoteAgentRow
                  key={node.key}
                  environmentId={threadRef.environmentId}
                  node={node}
                  panelRef={threadRef}
                  providers={providers}
                  providerEntries={providerEntries}
                />
              ) : (
                <AgentRow
                  key={node.key}
                  environmentId={threadRef.environmentId}
                  node={node}
                  providers={providers}
                  providerEntries={providerEntries}
                  onOpen={node.threadId === null ? null : (intent) => openThread(node, intent)}
                />
              ),
            )}
          </ul>
        )}
        {hidden > 0 ? (
          <Button
            variant="ghost"
            size="sm"
            className="mt-1 w-full"
            onClick={() => setVisibleCount((count) => count + AGENT_PAGE_COUNT)}
          >
            <T>
              Show <Var>{Math.min(hidden, AGENT_PAGE_COUNT)}</Var> more
            </T>
          </Button>
        ) : null}
      </div>
    </section>
  );
}
