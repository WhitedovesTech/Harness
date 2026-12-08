import { providerClients } from "@ocean/client-runtime/provider-clients";
import { describe, expect, it } from "vite-plus/test";

import {
  partitionAddableProviders,
  resolveWizardNavigation,
} from "./AddProviderInstanceDialog.logic";

describe("resolveWizardNavigation", () => {
  const invalidId = { instanceIdError: "Instance ID is required." };

  // regression: #2813 the wizard advanced past an invalid instance id
  it("blocks Next from Identity to Config while the instance id is invalid", () => {
    expect(resolveWizardNavigation(1, 2, 3, invalidId)).toEqual({
      kind: "blocked",
      step: 1,
      error: "Instance ID is required.",
    });
  });

  it("stops a direct Driver-to-Config skip at Identity and surfaces its error", () => {
    expect(resolveWizardNavigation(0, 2, 3, invalidId)).toEqual({
      kind: "blocked",
      step: 1,
      error: "Instance ID is required.",
    });
  });
});

describe("partitionAddableProviders", () => {
  it("lists the 14 curated vendor CLIs under Other AI subs and hides fx, cursor, and the raw ACP Registry", () => {
    const { featured, otherAiSubs } = partitionAddableProviders(providerClients.definitions);
    const featuredDrivers = featured.map((definition) => definition.driverKind);
    const otherIds = otherAiSubs.map((entry) => entry.id);
    const otherLabels = otherAiSubs.map((entry) => entry.label);

    expect(otherIds).toEqual([
      "kiro",
      "deepseek",
      "devin",
      "qwen-code",
      "gemini",
      "github-copilot-cli",
      "kimi-code",
      "mistral-vibe",
      "junie",
      "factory-droid",
      "amp-acp",
      "cline",
      "auggie",
      "minimax-code",
    ]);
    expect(otherLabels).toEqual([
      "Kiro",
      "DeepSeek",
      "Devin",
      "Qwen Code",
      "Gemini CLI",
      "GitHub Copilot",
      "Kimi Code",
      "Mistral Vibe",
      "Junie",
      "Factory Droid",
      "Amp",
      "Cline",
      "Auggie",
      "MiniMax Code",
    ]);
    expect(otherIds).not.toContain("kimi");
    expect(featuredDrivers).not.toContain("fx");
    expect(featuredDrivers).not.toContain("cursor");
    expect(featuredDrivers).not.toContain("acpRegistry");
    expect(featuredDrivers).toContain("grok");
    expect(featuredDrivers).toContain("codex");
    expect(featuredDrivers).toContain("claudeAgent");
    expect(featuredDrivers).toContain("antigravity");
  });
});
