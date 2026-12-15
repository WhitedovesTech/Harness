import { describe, expect, it } from "vite-plus/test";
import * as Schema from "effect/Schema";

import { DesktopBackendBootstrap, desktopBootstrapHome } from "./desktopBootstrap.ts";
import { LEGACY_DESKTOP_BOOTSTRAP_HOME_KEY } from "./legacyNames.ts";

const base = {
  mode: "desktop",
  noBrowser: true,
  port: 3773,
  host: "127.0.0.1",
  desktopBootstrapToken: "token",
  tailscaleServeEnabled: false,
  tailscaleServePort: 443,
};

const decodeBootstrap = Schema.decodeUnknownSync(DesktopBackendBootstrap);

describe("DesktopBackendBootstrap home", () => {
  it("reads the home written under the current key", () => {
    const bootstrap = decodeBootstrap({ ...base, oceanHome: "/home/a/.ocean" });
    expect(desktopBootstrapHome(bootstrap)).toBe("/home/a/.ocean");
  });

  it("falls back to the home written under the legacy key", () => {
    const bootstrap = decodeBootstrap({
      ...base,
      [LEGACY_DESKTOP_BOOTSTRAP_HOME_KEY]: "/home/a/legacy-home",
    });
    expect(desktopBootstrapHome(bootstrap)).toBe("/home/a/legacy-home");
  });
});
