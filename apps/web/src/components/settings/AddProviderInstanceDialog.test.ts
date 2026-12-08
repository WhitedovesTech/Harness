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
  it("lists only Kiro and DeepSeek under Other AI subs and hides fx, cursor, and acpRegistry", () => {
    const { featured, otherAiSubs } = partitionAddableProviders(providerClients.definitions);
    const featuredDrivers = featured.map((definition) => definition.driverKind);
    const otherDrivers = otherAiSubs.map((definition) => definition.driverKind);
    const allAddableDrivers = [...featuredDrivers, ...otherDrivers];

    expect(otherDrivers).toEqual(["kiro", "deepseek"]);
    expect(allAddableDrivers).not.toContain("fx");
    expect(allAddableDrivers).not.toContain("cursor");
    expect(allAddableDrivers).not.toContain("acpRegistry");
    expect(featuredDrivers).toContain("grok");
    expect(featuredDrivers).toContain("codex");
    expect(featuredDrivers).toContain("claudeAgent");
    expect(featuredDrivers).toContain("antigravity");
  });
});
