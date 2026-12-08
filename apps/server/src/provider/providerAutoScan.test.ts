import {
  findCuratedOtherAiSubById,
  ProviderDriverKind,
  ProviderInstanceId,
  type CuratedAcpRegistryOtherAiSub,
  type ManagedPolicySummary,
} from "@ocean/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  AUTO_SCAN_TARGETS,
  CURATED_ACP_AUTO_SCAN_TARGETS,
  selectAutoEnableProviders,
} from "./providerAutoScan.ts";

describe("providerAutoScan", () => {
  it("scans modern addable providers and all 12 curated ACP vendor CLIs, never cursor/fx/legacy kimi", () => {
    const drivers = AUTO_SCAN_TARGETS.map((target) => target.driver);
    expect(drivers).toContain("grok");
    expect(drivers).toContain("antigravity");
    expect(drivers).toContain("kiro");
    expect(drivers).toContain("deepseek");
    expect(drivers).not.toContain("cursor");
    expect(drivers).not.toContain("fx");
    expect(drivers).not.toContain("acpRegistry");

    const curatedAgentIds = CURATED_ACP_AUTO_SCAN_TARGETS.map(
      (target) => target.entry.registryAgentId,
    );
    expect(curatedAgentIds).toEqual([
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
    const kimiTarget = CURATED_ACP_AUTO_SCAN_TARGETS.find(
      (target) => target.entry.registryAgentId === "kimi-code",
    );
    expect(kimiTarget?.commands).toEqual(["kimi-code"]);
  });

  it("auto-enables discovered unconfigured providers and curated ACP CLIs while preserving explicit disables and managed policy", () => {
    const devin = findCuratedOtherAiSubById("devin") as CuratedAcpRegistryOtherAiSub;
    const gemini = findCuratedOtherAiSubById("gemini") as CuratedAcpRegistryOtherAiSub;
    const vibe = findCuratedOtherAiSubById("mistral-vibe") as CuratedAcpRegistryOtherAiSub;
    const policy: ManagedPolicySummary = {
      organization: "Acme",
      lockedSettings: [],
      limits: {
        providers: {
          allowedDrivers: [
            ProviderDriverKind.make("codex"),
            ProviderDriverKind.make("antigravity"),
            ProviderDriverKind.make("deepseek"),
            ProviderDriverKind.make("kiro"),
            ProviderDriverKind.make("acpRegistry"),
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
      discoveredCuratedAcp: [
        { entry: devin, matchedCommand: "devin" },
        { entry: gemini, matchedCommand: "gemini" },
        // `vibe` is not the `vibe-acp` ACP binary, so commandPath stays unset and registry handles launch.
        { entry: vibe, matchedCommand: "vibe" },
      ],
      existingInstances: {
        [ProviderInstanceId.make("kiro")]: {
          driver: ProviderDriverKind.make("kiro"),
          enabled: false,
        },
        [ProviderInstanceId.make("acpRegistry_gemini_custom")]: {
          driver: ProviderDriverKind.make("acpRegistry"),
          enabled: false,
          config: { agentId: "gemini" },
        },
      },
      managedPolicy: policy,
    });

    expect(selections).toEqual([
      {
        instanceId: "antigravity",
        instance: { driver: "antigravity", enabled: true },
      },
      {
        instanceId: "deepseek",
        instance: { driver: "deepseek", enabled: true },
      },
      {
        instanceId: "acpRegistry_devin",
        instance: {
          driver: "acpRegistry",
          enabled: true,
          displayName: "Devin",
          config: {
            agentId: "devin",
            distribution: "auto",
            registryIconUrl: "https://cdn.agentclientprotocol.com/registry/v1/latest/devin.svg",
            commandPath: "devin",
          },
        },
      },
      {
        instanceId: "acpRegistry_mistral_vibe",
        instance: {
          driver: "acpRegistry",
          enabled: true,
          displayName: "Mistral Vibe",
          config: {
            agentId: "mistral-vibe",
            distribution: "auto",
            registryIconUrl:
              "https://cdn.agentclientprotocol.com/registry/v1/latest/mistral-vibe.svg",
          },
        },
      },
    ]);
  });
});
