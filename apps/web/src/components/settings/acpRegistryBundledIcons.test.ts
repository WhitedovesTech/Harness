import { CURATED_OTHER_AI_SUBS } from "@ocean/contracts";
import { describe, expect, it } from "vite-plus/test";

import { bundledAcpRegistryIconSource } from "./acpRegistryBundledIcons";

describe("bundled ACP registry icons", () => {
  it("bundles every curated registry agent so Add provider never fetches the CDN", () => {
    const registrySubs = CURATED_OTHER_AI_SUBS.flatMap((sub) =>
      sub.kind === "acpRegistry" ? [sub] : [],
    );
    expect(registrySubs.length).toBeGreaterThan(0);
    for (const sub of registrySubs) {
      expect(bundledAcpRegistryIconSource(sub.iconUrl), sub.id).toEqual(expect.any(String));
    }
  });

  it("only answers for the exact official registry URL", () => {
    expect(
      bundledAcpRegistryIconSource(
        "https://cdn.agentclientprotocol.com/registry/v1/latest/devin.svg",
      ),
    ).not.toBeNull();
    expect(
      bundledAcpRegistryIconSource(
        "https://cdn.agentclientprotocol.com/registry/v1/latest/unknown-agent.svg",
      ),
    ).toBeNull();
    expect(
      bundledAcpRegistryIconSource(
        "https://cdn.agentclientprotocol.com.evil/registry/v1/latest/devin.svg",
      ),
    ).toBeNull();
  });
});
