import { scopedThreadKey } from "@ocean/client-runtime/environment";
import type { ScopedThreadRef } from "@ocean/contracts";
import { create } from "zustand";
import { useRightPanelStore } from "../../rightPanelStore";

export const useAgentMapRequest = create<{
  request: { threadKey: string; agentKey: string | null } | null;
}>(() => ({ request: null }));

export function openAgentMap(ref: ScopedThreadRef, agentKey: string | null = null) {
  useAgentMapRequest.setState({ request: { threadKey: scopedThreadKey(ref), agentKey } });
  useRightPanelStore.getState().open(ref, "workflow");
}
