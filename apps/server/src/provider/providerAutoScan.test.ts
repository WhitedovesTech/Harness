import {
  ProviderDriverKind,
  ProviderInstanceId,
  type ManagedPolicySummary,
} from "@ocean/contracts";
import { describe, expect, it } from "vite-plus/test";

import { AUTO_SCAN_TARGETS, selectAutoEnableProviders } from "./providerAutoScan.ts";

describe("providerAutoScan", () => {
  it("scans modern addable providers including DeepSeek, Kiro, Grok Build, and Antigravity, never cursor/fx/acpRegistry", () => {
    const drivers = AUTO_SCAN_TARGETS.map((target) => target.driver);
    expect(drivers).toContain("grok");
    expect(drivers).toContain("antigravity");
    expect(drivers).toContain("kiro");
    expect(drivers).toContain("deepseek");
    expect(drivers).not.toContain("cursor");
    expect(drivers).not.toContain("fx");
    expect(drivers).not.toContain("acpRegistry");
  });

  it("auto-enables discovered unconfigured providers while preserving explicit disables and managed policy", () => {
    const policy: ManagedPolicySummary = {
      source: "file",
      organizationName: "Acme",
      limits: {
        providers: {
          allowedDrivers: [
            ProviderDriverKind.make("codex"),
            ProviderDriverKind.make("antigravity"),
            ProviderDriverKind.make("deepseek"),
            ProviderDriverKind.make("kiro"),
          ],
        },
      },
    };

    const selections = selectAutoEnableProviders({
      discoveredDrivers: [
        ProviderDriverKind.make("codex"),
        ProviderDriverKind.make("antigravity"),
        ProviderDriverKind.make("deepseek"),
        ProviderDriverKind.make("kiro"),
        ProviderDriverKind.make("grok"),
      ],
      existingInstances: {
        // User explicitly turned off Kiro: must stay disabled.
        [ProviderInstanceId.make("kiro")]: {
          driver: ProviderDriverKind.make("kiro"),
          enabled: false,
        },
      },
      managedPolicy: policy,
    });

    // codex is already default-enabled, kiro is explicitly disabled, grok is disallowed by policy.
    expect(selections).toEqual([
      {
        instanceId: "antigravity",
        instance: { driver: "antigravity", enabled: true },
      },
      {
        instanceId: "deepseek",
        instance: { driver: "deepseek", enabled: true },
      },
    ]);
  });
});
