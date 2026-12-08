import type { AgentTreeNode } from "@ocean/client-runtime/state/thread-agent-tree";
import type { EnvironmentId } from "@ocean/contracts";
import { T, useGT, Var } from "gt-react";
import { InfoIcon } from "lucide-react";
import type { ReactNode } from "react";

import { Button } from "../ui/button";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import {
  McpServerList,
  ProviderMcpServerList,
  RuntimeModeSummary,
  useAgentMcpServers,
  useProviderMcpServers,
} from "./AgentAccess";

/** The last two folders of a path: enough to tell worktrees apart without a long line. */
function shortPath(path: string) {
  return path.split(/[\\/]/).filter(Boolean).slice(-2).join("/");
}

function Field(props: { readonly label: ReactNode; readonly children: ReactNode }) {
  return (
    <div className="flex flex-col gap-0.5">
      <dt className="text-2xs font-medium uppercase tracking-wide text-muted-foreground/80">
        {props.label}
      </dt>
      <dd className="m-0 min-w-0 text-xs">{props.children}</dd>
    </div>
  );
}

function StartedBy({ node }: { readonly node: AgentTreeNode }) {
  const { startedBy } = node;
  if (startedBy === null) return <T>You</T>;
  if (startedBy.kind === "user") return <T>You</T>;
  if (startedBy.kind === "workflow") {
    return startedBy.name === null ? (
      <T>A workflow step</T>
    ) : (
      <T>
        Workflow{" "}
        <span className="text-foreground/90">
          <Var>{startedBy.name}</Var>
        </span>
      </T>
    );
  }
  return startedBy.name === null ? (
    <T>Another agent</T>
  ) : (
    <T>
      Agent{" "}
      <span className="text-foreground/90">
        <Var>{startedBy.name}</Var>
      </span>
    </T>
  );
}

/** What an agent is, where it runs, what it may do and which MCP servers it has, beside its row. */
export function AgentDetailsPopover(props: {
  readonly node: AgentTreeNode;
  readonly environmentId: EnvironmentId;
  readonly modelLabel: string;
  readonly orchestrator?: boolean;
}) {
  const gt = useGT();
  const { node } = props;
  const servers = useAgentMcpServers(props.environmentId, node.access?.projectId ?? null);
  const { location, access, remote } = node;
  const ownServers = useProviderMcpServers(
    props.environmentId,
    node.driver,
    location?.worktreePath,
  );
  return (
    <Popover>
      <PopoverTrigger
        aria-label={gt("Details for {title}", { title: node.title })}
        render={<Button variant="ghost-muted" size="icon-xs" className="shrink-0" />}
      >
        <InfoIcon aria-hidden />
      </PopoverTrigger>
      <PopoverPopup width="md" align="end" padding="compact" data-testid="agent-details">
        <dl className="m-0 flex w-full flex-col gap-3 py-1 text-xs">
          <Field label={<T>Model</T>}>{props.modelLabel}</Field>
          {props.orchestrator || node.startedBy === null ? null : (
            <Field label={<T>Started by</T>}>
              <StartedBy node={node} />
            </Field>
          )}
          <Field label={<T>Runs on</T>}>
            {remote ? (
              <T>
                Environment{" "}
                <span className="text-foreground/90">
                  <Var>{remote.label}</Var>
                </span>
              </T>
            ) : location?.worktreePath ? (
              <span className="flex flex-col gap-0.5">
                {location.branch ? (
                  <span>
                    <Var>{location.branch}</Var>
                  </span>
                ) : null}
                <span className="truncate text-muted-foreground">
                  {shortPath(location.worktreePath)}
                </span>
              </span>
            ) : location?.branch ? (
              <T>
                Project folder on{" "}
                <span className="text-foreground/90">
                  <Var>{location.branch}</Var>
                </span>
              </T>
            ) : (
              <T>Project folder</T>
            )}
          </Field>
          {access ? (
            <Field label={<T>Permissions</T>}>
              <RuntimeModeSummary
                runtimeMode={access.runtimeMode}
                interactionMode={access.interactionMode}
                inherited={access.inherited}
              />
            </Field>
          ) : null}
          <Field label={<T>MCP servers</T>}>
            <McpServerList servers={servers} subagent={access?.subagent === true} />
            {ownServers.length > 0 ? (
              <ProviderMcpServerList servers={ownServers} className="pt-1.5" />
            ) : null}
          </Field>
        </dl>
      </PopoverPopup>
    </Popover>
  );
}
