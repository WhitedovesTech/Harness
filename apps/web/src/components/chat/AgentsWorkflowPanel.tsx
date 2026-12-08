import { scopeThreadRef } from "@ocean/client-runtime/environment";
import type { SideThreadOpenIntent } from "@ocean/client-runtime/side-thread";
import { resolveSubagentMetadata } from "@ocean/client-runtime/state/subagent-display";
import {
  agentTreeBreakdown,
  type AgentTree,
  type AgentTreeNode,
  type AgentTreeStatus,
} from "@ocean/client-runtime/state/thread-agent-tree";
import type { ScopedThreadRef, ServerProvider } from "@ocean/contracts";
import { useNavigate } from "@tanstack/react-router";
import { msg, T, useGT, useMessages, Var } from "gt-react";
import { useState } from "react";

import { useSideThreadTrigger } from "../../hooks/useSideThreadTrigger";
import { cn } from "../../lib/utils";
import { openSideThread } from "../../lib/sideChatPane";
import { deriveProviderInstanceEntries, type ProviderInstanceEntry } from "../../providerInstances";
import { useEnvironmentProviders } from "../../state/environments";
import { useAgentTree } from "../../state/entities";
import { useLinkedThreadOpener } from "../../state/linkedThreadView";
import { buildThreadRouteParams } from "../../threadRoutes";
import { Button } from "../ui/button";
import { AgentDetailsPopover } from "./AgentDetailsPopover";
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
