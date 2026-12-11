import type { ResourceTelemetryProcess, ResourceTelemetrySnapshot } from "@ocean/contracts";

export type SystemUsageRowId = "total" | "server" | "agents";

export interface SystemUsageRow {
  readonly id: SystemUsageRowId;
  readonly cpuPercent: number;
  readonly rssBytes: number;
  readonly processCount: number;
}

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
 * and the agent and tool processes the server launched (provider CLIs, terminals). Rows other
 * than the total never overlap, so they add up.
 */
export function systemUsageRows(snapshot: ResourceTelemetrySnapshot): readonly SystemUsageRow[] {
  const { processes } = snapshot;
  return [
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
}

export type SystemProcessLabelId =
  | "server"
  | "monitor"
  | "claude"
  | "codex"
  | "opencode"
  | "cursor"
  | "grok"
  | "antigravity"
  | "kiro"
  | "pi"
  | "muse"
  | "shell"
  | "process";

export interface SystemProcessRow {
  readonly key: string;
  readonly labelId: SystemProcessLabelId;
  /** Raw process name, shown when the label is the generic fallback. */
  readonly name: string;
  readonly cpuPercent: number;
  readonly rssBytes: number;
  readonly depth: number;
  /** Ocean thread whose provider session spawned this process, when the server attributed it. */
  readonly threadId: string | null;
}

const PROVIDER_LABELS: readonly SystemProcessLabelId[] = [
  "claude",
  "codex",
  "opencode",
  "cursor",
  "grok",
  "antigravity",
  "kiro",
  "pi",
  "muse",
];

const SHELL_NAMES = new Set([
  "powershell",
  "pwsh",
  "bash",
  "zsh",
  "fish",
  "sh",
  "cmd",
  "conhost",
  "nu",
]);

function labelIdFor(process: ResourceTelemetryProcess): SystemProcessLabelId {
  switch (process.category) {
    case "server":
      return "server";
    case "resource-monitor":
      return "monitor";
    case "terminal-root":
      return "shell";
    default:
      break;
  }
  const haystack = `${process.name} ${process.command}`.toLowerCase();
  const segments = new Set(haystack.split(/[^a-z0-9]+/));
  if (SHELL_NAMES.has(process.name.toLowerCase()) || segments.has("shell")) return "shell";
  for (const label of PROVIDER_LABELS) {
    if (label === "pi" ? segments.has("pi") || haystack.includes("pi.dev") : segments.has(label)) {
      return label;
    }
  }
  return "process";
}

/**
 * One row per live Ocean process, busiest first. Provider CLIs launched by the server and
 * terminals are labelled from their executable name; the in-process api provider runs inside
 * the server process, so it has no row of its own.
 */
export function systemProcessRows(
  snapshot: ResourceTelemetrySnapshot,
): readonly SystemProcessRow[] {
  return snapshot.processes
    .map((process) => ({
      key: `${process.identity.pid}:${process.identity.startTimeMs}`,
      labelId: labelIdFor(process),
      name: process.name,
      cpuPercent: process.cpuPercent,
      rssBytes: process.residentBytes,
      depth: process.depth,
      threadId: process.attribution?.threadId ?? null,
    }))
    .sort(
      (left, right) =>
        right.cpuPercent - left.cpuPercent ||
        right.rssBytes - left.rssBytes ||
        left.key.localeCompare(right.key),
    );
}
