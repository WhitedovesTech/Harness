import type { UsageProviderKind } from "@ocean/contracts";

export function providerColors(scheme: "light" | "dark"): Record<UsageProviderKind, string> {
  return {
    claude: "#d97757",
    codex: scheme === "dark" ? "#e6e6e6" : "#3c3c43",
    grok: scheme === "dark" ? "#a1a1aa" : "#52525b",
    cursor: "#8b8b8b",
    opencode: "#5b9bbd",
    deepseek: scheme === "dark" ? "#7f95ff" : "#4d6bfe",
    kiro: scheme === "dark" ? "#b794e2" : "#8b5fbf",
    acp: scheme === "dark" ? "#8fc59c" : "#527f60",
    antigravity: "#8c7bd1",
    pi: "#4d9f8a",
    muse: "#0866ff",
  };
}
