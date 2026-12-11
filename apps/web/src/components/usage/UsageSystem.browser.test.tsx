import type { EnvironmentId, ResourceTelemetrySnapshot } from "@ocean/contracts";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/index.css";

import { render } from "../../../test/render";
import { UsageSystem } from "./UsageSystem";

const snapshot = vi.hoisted(
  () =>
    ({
      processes: [
        {
          identity: { pid: 10, startTimeMs: 1 },
          category: "server",
          name: "ocean-server",
          command: "ocean-server",
          cpuPercent: 2.5,
          residentBytes: 100 * 1024 * 1024,
          depth: 0,
        },
        {
          identity: { pid: 11, startTimeMs: 1 },
          category: "server-child",
          name: "codex",
          command: "codex app-server",
          cpuPercent: 25,
          residentBytes: 400 * 1024 * 1024,
          depth: 1,
          attribution: { threadId: "thread-1" },
        },
        {
          identity: { pid: 12, startTimeMs: 1 },
          category: "electron-main",
          name: "electron",
          command: "electron",
          cpuPercent: 5,
          residentBytes: 200 * 1024 * 1024,
          depth: 0,
        },
      ],
      health: { native: { status: "healthy" } },
    }) as unknown as ResourceTelemetrySnapshot,
);

vi.mock(import("../../lib/resourceTelemetryState"), () => ({
  useResourceTelemetry: () => ({
    data: snapshot,
    error: null,
    isPending: false,
    refresh: () => {},
    retry: async () => snapshot,
  }),
  useHostResources: () => ({
    sampledAt: 1,
    cpuUtilization: 0.42,
    cpuCount: 8,
    availableMemoryBytes: 8 * 1024 * 1024 * 1024,
    totalMemoryBytes: 16 * 1024 * 1024 * 1024,
  }),
}));

it("renders whole-machine meters and the sorted process table from the mocked stream", async () => {
  await using _screen = await render(
    <UsageSystem environmentId={"env-1" as EnvironmentId} label={null} />,
  );

  await expect.element(page.getByText("Machine CPU")).toBeVisible();
  await expect.element(page.getByText("42%")).toBeVisible();
  await expect.element(page.getByText("8.00 GB / 16.0 GB")).toBeVisible();

  const processCells = page.getByRole("cell").filter({ hasText: "Codex" });
  await expect.element(processCells.first()).toBeVisible();
  await expect.element(page.getByText("Ocean server")).toBeVisible();
  await expect.element(page.getByText("App window")).toBeVisible();
  await expect.element(page.getByText("400 MB")).toBeVisible();
  await expect.element(page.getByText("25%")).toBeVisible();

  // Busiest first: the Codex row renders above the server row.
  const labels = page
    .getByRole("row")
    .elements()
    .map((row) => row.textContent ?? "");
  const codexRow = labels.findIndex((text) => text.includes("Codex"));
  const serverRow = labels.findIndex((text) => text.includes("Ocean server"));
  expect(codexRow).toBeGreaterThan(-1);
  expect(serverRow).toBeGreaterThan(codexRow);

  // The attributed provider row links to its thread (title falls back to the id without shells).
  const threadLink = page.getByRole("link", { name: "thread-1" });
  await expect.element(threadLink).toBeVisible();
  expect(threadLink.element().getAttribute("href")).toContain("/env-1/thread-1");
});
