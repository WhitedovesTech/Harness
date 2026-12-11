import type { ThreadStructureVisibleTurnItem } from "@ocean/client-runtime/state/shell";
import { msg, T, useGT, useMessages, Var } from "gt-react";
import {
  ChevronRightIcon,
  CircleCheckIcon,
  CircleXIcon,
  Clock3Icon,
  DotIcon,
  PauseCircleIcon,
  SquareIcon,
  TerminalIcon,
} from "lucide-react";
import { useState, type ComponentProps } from "react";
import {
  AuthOrchestrationOperateScope,
  isOrchestrationV2WorkActive,
  type OrchestrationV2Subagent,
  type ScopedThreadRef,
} from "@ocean/contracts";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { cn } from "../../lib/utils";
import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";
import { readEnvironmentScope, useEnvironmentScope } from "./agentMapPermissions";

export const AGENT_CARD_CLASS =
  "min-w-0 overflow-hidden rounded-lg border border-border/70 bg-card";

const STATUS = {
  pending: {
    label: msg("Starting", { $context: "agent status" }),
    icon: Clock3Icon,
    tone: "text-info bg-info/10",
  },
  running: {
    label: msg("Running", { $context: "agent status" }),
    icon: DotIcon,
    tone: "text-info bg-info/10",
  },
  waiting: {
    label: msg("Waiting", { $context: "agent status" }),
    icon: PauseCircleIcon,
    tone: "text-warning-foreground bg-warning/12",
  },
  idle: {
    label: msg("Idle · resumable", { $context: "subagent status" }),
    icon: PauseCircleIcon,
    tone: "text-muted-foreground bg-muted",
  },
  completed: {
    label: msg("Done", { $context: "agent status" }),
    icon: CircleCheckIcon,
    tone: "text-success-foreground bg-success/12",
  },
  failed: {
    label: msg("Failed", { $context: "agent status" }),
    icon: CircleXIcon,
    tone: "text-destructive-foreground bg-destructive/10",
  },
  cancelled: {
    label: msg("Cancelled", { $context: "agent status" }),
    icon: SquareIcon,
    tone: "text-muted-foreground bg-muted",
  },
  interrupted: {
    label: msg("Stopped", { $context: "agent status" }),
    icon: SquareIcon,
    tone: "text-muted-foreground bg-muted",
  },
};

export function AgentStatus(props: {
  readonly status: OrchestrationV2Subagent["status"];
  readonly label?: string | null | undefined;
}) {
  const m = useMessages();
  const { icon: Icon, label, tone } = STATUS[props.status];
  return (
    <span
      className={cn(
        "inline-flex w-fit max-w-full items-center gap-1 rounded-md px-1.5 py-0.5 text-2xs font-medium leading-4",
        tone,
      )}
    >
      <Icon aria-hidden className="size-3 shrink-0" />
      <span className="min-w-0 truncate">{props.label ?? m(label)}</span>
    </span>
  );
}

export function summarizeAgentToolCalls(items: ReadonlyArray<ThreadStructureVisibleTurnItem>) {
  return items.flatMap(({ item }) => {
    if (item.type === "command_execution") return [{ id: item.id, label: item.input }];
    if (item.type === "dynamic_tool" && item.toolName)
      return [{ id: item.id, label: item.toolName }];
    if (item.type === "file_change") return [{ id: item.id, label: item.fileName }];
    if (item.type === "file_search" && item.pattern) return [{ id: item.id, label: item.pattern }];
    return [];
  });
}

export function AgentToolCalls({
  tools,
}: {
  readonly tools: ReadonlyArray<{ readonly id: string; readonly label: string }>;
}) {
  if (tools.length === 0) return null;
  return (
    <details className="group/tools min-w-0">
      <summary className="flex w-fit cursor-pointer list-none items-center gap-1.5 rounded-sm py-1 text-xs text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring [&::-webkit-details-marker]:hidden">
        <ChevronRightIcon aria-hidden className="size-3 group-open/tools:rotate-90" />
        <T>
          Tool calls (<Var>{tools.length}</Var>)
        </T>
      </summary>
      <ol className="mt-1 max-h-44 space-y-1 overflow-auto border-s border-border ps-2">
        {tools.map((tool) => (
          <li
            key={tool.id}
            className="flex min-w-0 items-baseline gap-2 text-xs text-muted-foreground"
          >
            <TerminalIcon aria-hidden className="size-3 shrink-0 self-start" />
            <code className="min-w-0 whitespace-pre-wrap break-all">{tool.label}</code>
          </li>
        ))}
      </ol>
    </details>
  );
}

export function AgentStopButton({
  environmentId,
  agent,
  size = "xs",
}: {
  readonly environmentId: ScopedThreadRef["environmentId"];
  readonly agent: OrchestrationV2Subagent | null | undefined;
  readonly size?: ComponentProps<typeof Button>["size"];
}) {
  const gt = useGT();
  const allowed = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const interrupt = useAtomCommand(threadEnvironment.interruptTurn);
  const [stopping, setStopping] = useState(false);
  if (
    !allowed ||
    !agent ||
    !agent.startedAt ||
    !isOrchestrationV2WorkActive(agent.status) ||
    (agent.origin !== "app_owned" &&
      (agent.driver !== "claudeAgent" ||
        agent.runId == null ||
        agent.nativeTaskRef?.strength !== "strong" ||
        agent.nativeTaskRef.nativeId === null))
  )
    return null;
  return (
    <Button
      variant="ghost-destructive"
      size={size}
      disabled={stopping}
      onClick={async () => {
        if (!readEnvironmentScope(environmentId, AuthOrchestrationOperateScope)) return;
        setStopping(true);
        const result = await interrupt({
          environmentId,
          input: { threadId: agent.threadId, subagentId: agent.id },
        });
        setStopping(false);
        if (result._tag === "Failure") {
          toastManager.add({ type: "error", title: gt("Could not stop subagent") });
        }
      }}
    >
      <SquareIcon aria-hidden />
      <T>Stop</T>
    </Button>
  );
}
