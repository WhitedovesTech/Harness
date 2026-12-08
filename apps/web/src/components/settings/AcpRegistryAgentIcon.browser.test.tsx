import { describe, expect, it, vi } from "vite-plus/test";

import { render } from "../../../test/render";

import "../../index.css";

import { AcpRegistryAgentIcon } from "./AcpRegistryIcon";

const DEVIN_CDN_ICON = "https://cdn.agentclientprotocol.com/registry/v1/latest/devin.svg";

function registryCdnRequests() {
  return performance
    .getEntriesByType("resource")
    .map((entry) => entry.name)
    .filter((name) => name.includes("cdn.agentclientprotocol.com"));
}

describe("AcpRegistryAgentIcon", () => {
  it("draws a bundled curated icon from the app without requesting the registry CDN", async () => {
    await using _screen = await render(<AcpRegistryAgentIcon icon={DEVIN_CDN_ICON} />, {
      router: false,
    });

    await vi.waitFor(() => {
      const image = document.querySelector<HTMLImageElement>("img[src]");
      expect(image, "bundled icon is rendered").not.toBeNull();
      expect(image?.src).not.toContain("cdn.agentclientprotocol.com");
      expect(image?.complete && image.naturalWidth > 0).toBe(true);
    });
    expect(registryCdnRequests()).toEqual([]);
  });
});
