import { CURATED_OTHER_AI_SUBS } from "@ocean/contracts";
import { describe, expect, it } from "vite-plus/test";

import { bundledAcpRegistryIconXml } from "./acpRegistryBundledIcons";

describe("mobile bundled ACP registry icons", () => {
  it("bundles all 12 curated registry agents so mobile never fetches the CDN", () => {
    const registrySubs = CURATED_OTHER_AI_SUBS.flatMap((sub) =>
      sub.kind === "acpRegistry" ? [sub] : [],
    );
    expect(registrySubs).toHaveLength(12);
    for (const sub of registrySubs) {
      const xml = bundledAcpRegistryIconXml(sub.iconUrl);
      expect(xml, sub.id).toContain("<svg");
      expect(xml, sub.id).toContain("currentColor");
    }
  });

  it("only answers for the exact official registry URL", () => {
    expect(
      bundledAcpRegistryIconXml("https://cdn.agentclientprotocol.com/registry/v1/latest/devin.svg"),
    ).not.toBeNull();
    expect(
      bundledAcpRegistryIconXml(
        "https://cdn.agentclientprotocol.com/registry/v1/latest/unknown-agent.svg",
      ),
    ).toBeNull();
    expect(
      bundledAcpRegistryIconXml(
        "https://cdn.agentclientprotocol.com.evil/registry/v1/latest/devin.svg",
      ),
    ).toBeNull();
  });
});
