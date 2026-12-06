import {
  deriveThreadTurnSubagents,
  resolveSubagentPillSegment,
} from "@ocean/client-runtime/state/thread-subagents";
import {
  agentTreeHeadline,
  agentTreeProviderInstances,
} from "@ocean/client-runtime/state/thread-agent-tree";
import type { ScopedThreadRef } from "@ocean/contracts";
import { useGT, useMessages } from "gt-react";
import { WorkflowIcon } from "lucide-react";

import { deriveProviderInstanceEntries } from "../../providerInstances";
import { useRightPanelStore } from "../../rightPanelStore";
import { useAgentTree, useQuietThreadProjection } from "../../state/entities";
import { useEnvironmentProviders } from "../../state/environments";
import { ComposerBanner } from "./ComposerBanner";
import { ProviderInstanceIcon } from "./ProviderInstanceIcon";

const PROVIDER_ICON_LIMIT = 3;

/**
 * A shoulder tab on the composer that says how many agents the thread has going and opens the
 * workflow view. Agents that finished stay on it until a later turn replaces them, as on mobile.
 */
export function AgentsComposerTab({ threadRef }: { readonly threadRef: ScopedThreadRef | null }) {
  const gt = useGT();
  const m = useMessages();
  const tree = useAgentTree(threadRef);
  const projection = useQuietThreadProjection(threadRef)?.projection ?? null;
  const providersByEnvironment = useEnvironmentProviders();
  if (threadRef === null || tree === null || tree.counts.total === 0) return null;
  const { counts } = tree;
  const reachable =
    counts.live > 0 ||
    (projection !== null &&
      resolveSubagentPillSegment(deriveThreadTurnSubagents(projection)) !== null);
  if (!reachable) return null;
  const headline = agentTreeHeadline(counts, m);
  const providerEntries = deriveProviderInstanceEntries(
    providersByEnvironment.get(threadRef.environmentId) ?? [],
  );
  const entries = agentTreeProviderInstances(tree.agents, PROVIDER_ICON_LIMIT).flatMap(
    (instanceId) => providerEntries.find((entry) => entry.instanceId === instanceId) ?? [],
  );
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
          {entries.length > 0 ? (
            <span aria-hidden className="flex shrink-0 -space-x-1">
              {entries.map((entry) => (
                <ProviderInstanceIcon
                  key={entry.instanceId}
                  driverKind={entry.driverKind}
                  displayName={entry.displayName}
                  accentColor={entry.accentColor}
                  acpRegistryAgentId={entry.acpRegistryAgentId}
                  acpRegistryIconUrl={entry.acpRegistryIconUrl}
                  showBadge={false}
                  size="compact"
                  iconClassName="size-3.5"
                />
              ))}
            </span>
          ) : null}
          <span className="truncate">{headline}</span>
          {counts.live > 0 ? <ComposerBanner.Dot className="text-info" /> : null}
        </ComposerBanner.Content>
      </ComposerBanner.Row>
    </ComposerBanner.Root>
  );
}
