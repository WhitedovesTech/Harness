import { officialAcpRegistryIconUrlForAgentId } from "@ocean/contracts";

import devinIcon from "../../assets/acp-registry-icons/devin.svg?url";
import factoryDroidIcon from "../../assets/acp-registry-icons/factory-droid.svg?url";
import geminiIcon from "../../assets/acp-registry-icons/gemini.svg?url";
import githubCopilotCliIcon from "../../assets/acp-registry-icons/github-copilot-cli.svg?url";
import junieIcon from "../../assets/acp-registry-icons/junie.svg?url";
import kimiCodeIcon from "../../assets/acp-registry-icons/kimi-code.svg?url";
import mistralVibeIcon from "../../assets/acp-registry-icons/mistral-vibe.svg?url";
import qwenCodeIcon from "../../assets/acp-registry-icons/qwen-code.svg?url";
import ampAcpIcon from "../../assets/acp-registry-icons/amp-acp.svg?url";
import clineIcon from "../../assets/acp-registry-icons/cline.svg?url";
import auggieIcon from "../../assets/acp-registry-icons/auggie.svg?url";
import minimaxCodeIcon from "../../assets/acp-registry-icons/minimax-code.svg?url";

// Copies of the registry CDN's icons for the curated "Other AI subs", so the app
// never fetches them at runtime. Keep in sync with `curatedOtherAiSubs.ts`; a test
// fails when a curated agent has no bundled icon.
const BUNDLED_ICONS: ReadonlyArray<readonly [agentId: string, source: string]> = [
  ["devin", devinIcon],
  ["qwen-code", qwenCodeIcon],
  ["gemini", geminiIcon],
  ["github-copilot-cli", githubCopilotCliIcon],
  ["kimi-code", kimiCodeIcon],
  ["mistral-vibe", mistralVibeIcon],
  ["junie", junieIcon],
  ["factory-droid", factoryDroidIcon],
  ["amp-acp", ampAcpIcon],
  ["cline", clineIcon],
  ["auggie", auggieIcon],
  ["minimax-code", minimaxCodeIcon],
];

const BUNDLED_ICON_SOURCES = new Map<string, string>(
  BUNDLED_ICONS.flatMap(([agentId, source]) => {
    const iconUrl = officialAcpRegistryIconUrlForAgentId(agentId);
    return iconUrl === null ? [] : [[iconUrl, source] as const];
  }),
);

/** The bundled copy of an official registry icon URL, or null when the registry icon is not bundled. */
export function bundledAcpRegistryIconSource(iconUrl: string): string | null {
  return BUNDLED_ICON_SOURCES.get(iconUrl) ?? null;
}
