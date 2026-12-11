import { describe, expect, it } from "vite-plus/test";

import { deviceOsLabel } from "./AccountSettingsPanel.logic";

describe("deviceOsLabel", () => {
  it("maps raw platform strings to friendly OS names", () => {
    expect(deviceOsLabel("win32")).toBe("Windows");
    expect(deviceOsLabel("darwin")).toBe("macOS");
    expect(deviceOsLabel("linux")).toBe("Linux");
    expect(deviceOsLabel("ios")).toBe("iOS");
    expect(deviceOsLabel("android")).toBe("Android");
  });

  it("keeps detailed or unknown OS labels unchanged", () => {
    expect(deviceOsLabel("iOS 19")).toBe("iOS 19");
    expect(deviceOsLabel("Windows")).toBe("Windows");
    expect(deviceOsLabel("Darwin 24")).toBe("Darwin 24");
    expect(deviceOsLabel(" WIN32 ")).toBe("Windows");
  });
});
