import { describe, expect, it } from "vite-plus/test";

import { mobileApplicationActiveWakeup, nextMobileBackgroundedAtMs } from "./app-state-wakeups";

describe("mobileApplicationActiveWakeup", () => {
  it("keeps short inactive or background transitions as probes and long ones as long resumes", () => {
    const inactiveAt = nextMobileBackgroundedAtMs("inactive", null, 1_000);
    expect(inactiveAt).toBe(1_000);
    // Moving from inactive -> background preserves the initial suspend timestamp.
    expect(nextMobileBackgroundedAtMs("background", inactiveAt, 2_500)).toBe(1_000);

    expect(mobileApplicationActiveWakeup(inactiveAt, 5_000)).toBe("application-active-probe");
    expect(mobileApplicationActiveWakeup(inactiveAt, 11_000)).toBe("application-active-long");
    expect(nextMobileBackgroundedAtMs("active", inactiveAt, 11_000)).toBeNull();
  });
});
