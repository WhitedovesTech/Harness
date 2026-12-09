import {
  deriveThreadTurnSubagents,
  resolveSubagentPillSegment,
} from "@ocean/client-runtime/state/thread-subagents";
import { agentTreeHeadline } from "@ocean/client-runtime/state/thread-agent-tree";
import type { ScopedThreadRef } from "@ocean/contracts";
import { useGT, useMessages } from "gt-react";
import { WorkflowIcon } from "lucide-react";

import { useAgentTree, useQuietThreadProjection } from "../../state/entities";
import { useRightPanelStore } from "../../rightPanelStore";
import { ComposerBanner } from "./ComposerBanner";

/**
 * A shoulder tab on the composer that says how many agents the thread has going and opens the
 * workflow view. Agents that finished stay on it until a later turn replaces them, as on mobile.
 */
export function AgentsComposerTab({ threadRef }: { readonly threadRef: ScopedThreadRef | null }) {
  const gt = useGT();
  const m = useMessages();
  const tree = useAgentTree(threadRef);
  const projection = useQuietThreadProjection(threadRef)?.projection ?? null;
  if (threadRef === null || tree === null || tree.counts.total === 0) return null;
  const { counts } = tree;
  const reachable =
    counts.live > 0 ||
    (projection !== null &&
      resolveSubagentPillSegment(deriveThreadTurnSubagents(projection)) !== null);
  if (!reachable) return null;
  const headline = agentTreeHeadline(counts, m);
  const count = counts.live || counts.total;
  return (
    <ComposerBanner.Root density="comfortable" width="content" data-composer-shoulder-tab>
      <ComposerBanner.Row
        render={<button type="button" />}
        data-agents-composer-tab="true"
        aria-label={gt("{summary}. Open agents.", { summary: headline })}
        className="text-muted-foreground transition-colors duration-200 hover:text-foreground"
        onPointerDown={(event) => event.preventDefault()}
        onClick={() => useRightPanelStore.getState().open(threadRef, "workflow")}
      >
        <ComposerBanner.Icon>
          <WorkflowIcon />
        </ComposerBanner.Icon>
        <ComposerBanner.Content>
          <ComposerBanner.Dot
            className={
              counts.waiting > 0
                ? "text-warning"
                : counts.live > 0
                  ? "text-info"
                  : counts.failed > 0
                    ? "text-destructive"
                    : "text-muted-foreground"
            }
          />
          <span className="truncate">
            {counts.live > 0
              ? gt("{count, plural, one {{count} agent running} other {{count} agents running}}", {
                  count,
                })
              : gt("{count, plural, one {{count} agent} other {{count} agents}}", { count })}
          </span>
        </ComposerBanner.Content>
      </ComposerBanner.Row>
    </ComposerBanner.Root>
  );
}
