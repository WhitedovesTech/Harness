import type { ResourceTelemetryProcess, ResourceTelemetrySnapshot } from "@ocean/contracts";

export type SystemUsageRowId = "total" | "server" | "agents" | "shell";

export interface SystemUsageRow {
  readonly id: SystemUsageRowId;
  readonly cpuPercent: number;
  readonly rssBytes: number;
  readonly processCount: number;
}

const ELECTRON_PREFIX = "electron-";

function sum(id: SystemUsageRowId, processes: readonly ResourceTelemetryProcess[]): SystemUsageRow {
  return {
    id,
    cpuPercent: processes.reduce((total, process) => total + process.cpuPercent, 0),
    rssBytes: processes.reduce((total, process) => total + process.residentBytes, 0),
    processCount: processes.length,
  };
}

/**
 * Splits the app's own footprint into what a user can reason about: the whole app, the server,
 * the agent and tool processes the server launched (provider CLIs, terminals), and the desktop
 * shell. Rows other than the total never overlap, so they add up.
 */
export function systemUsageRows(snapshot: ResourceTelemetrySnapshot): readonly SystemUsageRow[] {
  const { processes } = snapshot;
  const shell = processes.filter((process) => process.category.startsWith(ELECTRON_PREFIX));
  const rows: SystemUsageRow[] = [
    sum("total", processes),
    sum(
      "server",
      processes.filter((process) => process.category === "server"),
    ),
    sum(
      "agents",
      processes.filter(
        (process) => process.category === "server-child" || process.category === "terminal-root",
      ),
    ),
  ];
  if (shell.length > 0) rows.push(sum("shell", shell));
  return rows;
}
