import type { ResourceTelemetryProcess, ResourceTelemetrySnapshot } from "@ocean/contracts";
import { expect, it } from "vite-plus/test";

import { systemProcessRows, systemUsageRows } from "./usageSystemRows";

const process = (
  pid: number,
  category: ResourceTelemetryProcess["category"],
  cpuPercent: number,
  residentBytes: number,
  extra: Record<string, unknown> = {},
) =>
  ({
    identity: { pid, startTimeMs: 1 },
    category,
    cpuPercent,
    residentBytes,
    depth: 0,
    name: `process-${pid}`,
    command: `process-${pid}`,
    ...extra,
  }) as never;

const snapshot = (processes: unknown[]) => ({ processes }) as never as ResourceTelemetrySnapshot;

it("splits the footprint into non-overlapping rows that add up to the total", () => {
  const rows = systemUsageRows(
    snapshot([
      process(1, "server", 2, 100),
      process(2, "server-child", 10, 400),
      process(3, "terminal-root", 1, 50),
    ]),
  );
  expect(rows.map((row) => row.id)).toEqual(["total", "server", "agents"]);
  const byId = Object.fromEntries(rows.map((row) => [row.id, row]));
  expect(byId.total).toMatchObject({ cpuPercent: 13, rssBytes: 550, processCount: 3 });
  expect(byId.server).toMatchObject({ cpuPercent: 2, rssBytes: 100 });
  expect(byId.agents).toMatchObject({ cpuPercent: 11, rssBytes: 450, processCount: 2 });
});

it("keeps only the total, server and agents rows for a headless server", () => {
  const rows = systemUsageRows(snapshot([process(1, "server", 1, 10)]));
  expect(rows.map((row) => row.id)).toEqual(["total", "server", "agents"]);
});

it("labels processes and sorts busiest first", () => {
  const rows = systemProcessRows(
    snapshot([
      process(1, "server", 2, 100),
      process(2, "server-child", 30, 400, { name: "codex", command: "codex app-server" }),
      process(3, "terminal-root", 1, 50, { name: "pwsh", command: "pwsh" }),
      process(5, "server-child", 30, 400, { name: "node", command: "node worker.js", depth: 2 }),
    ]),
  );
  expect(rows.map((row) => row.key)).toEqual(["2:1", "5:1", "1:1", "3:1"]);
  expect(rows.map((row) => row.labelId)).toEqual(["codex", "process", "server", "shell"]);
  expect(rows[1]).toMatchObject({ name: "node", depth: 2 });
});
