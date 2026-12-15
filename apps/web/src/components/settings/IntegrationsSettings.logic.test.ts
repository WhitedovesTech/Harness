import { describe, expect, it, vi } from "vite-plus/test";
import type { EnvironmentId } from "@ocean/contracts";

import { clearBrowserProfileData } from "./IntegrationsSettings";

const environmentId = "environment-a" as EnvironmentId;
const secondEnvironmentId = "environment-b" as EnvironmentId;

describe("clearBrowserProfileData", () => {
  it("does not report success without a server browser", async () => {
    const clear = vi.fn().mockResolvedValue(undefined);

    await expect(
      clearBrowserProfileData("profile-a", { environmentIds: [], clear }),
    ).rejects.toThrow();
    expect(clear).not.toHaveBeenCalled();
  });

  it("clears every server-hosted copy of the profile", async () => {
    const clear = vi.fn().mockResolvedValue(undefined);
    await clearBrowserProfileData("profile-a", {
      environmentIds: [environmentId, secondEnvironmentId],
      clear,
    });
    expect(clear).toHaveBeenCalledTimes(2);
    expect(clear).toHaveBeenCalledWith(environmentId, "profile-a");
    expect(clear).toHaveBeenCalledWith(secondEnvironmentId, "profile-a");
  });

  it("fails when a server copy fails", async () => {
    const failure = new Error("server failed");
    await expect(
      clearBrowserProfileData("profile-a", {
        environmentIds: [environmentId],
        clear: vi.fn().mockRejectedValue(failure),
      }),
    ).rejects.toBe(failure);
  });
});
