import { scopeThreadRef } from "@ocean/client-runtime/environment";
import type { EnvironmentId, ThreadId } from "@ocean/contracts";
import { Link } from "@tanstack/react-router";
import { msg, useGT, useMessages } from "gt-react";
import { useState, useSyncExternalStore } from "react";

import { formatBytes } from "../../lib/formatBytes";
import { useQuietThreadShells } from "../../state/entities";
import { buildThreadRouteParams } from "../../threadRoutes";
import { useHostResources, useResourceTelemetry } from "../../lib/resourceTelemetryState";
import { Button } from "../ui/button";
import { Skeleton } from "../ui/skeleton";
import {
  systemProcessRows,
  systemUsageRows,
  type SystemProcessLabelId,
  type SystemProcessRow,
} from "./usageSystemRows";

const PROCESS_LABELS: Record<SystemProcessLabelId, string> = {
  server: msg("Ocean server"),
  monitor: msg("Resource monitor"),
  appWindow: msg("App window"),
  windowContent: msg("Window content"),
  gpu: msg("GPU process"),
  utility: msg("Utility process"),
  claude: msg("Claude Code"),
  codex: msg("Codex"),
  opencode: msg("OpenCode"),
  cursor: msg("Cursor"),
  grok: msg("Grok"),
  antigravity: msg("Antigravity"),
  kiro: msg("Kiro"),
  pi: msg("Pi"),
  muse: msg("Muse"),
  shell: msg("Terminal / shell"),
  process: msg("Process"),
};

const MAX_PROCESS_ROWS = 25;

function subscribeToVisibility(onChange: () => void) {
  document.addEventListener("visibilitychange", onChange);
  return () => document.removeEventListener("visibilitychange", onChange);
}

const isDocumentVisible = () => document.visibilityState === "visible";

function formatCpu(percent: number) {
  return `${percent.toFixed(percent >= 10 ? 0 : 1)}%`;
}

function Metric({ label, value }: { readonly label: string; readonly value: string }) {
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <span className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
        {label}
      </span>
      <span className="text-3xl font-semibold tracking-tight tabular-nums">{value}</span>
    </div>
  );
}

function HostMeter({
  label,
  value,
  fraction,
}: {
  readonly label: string;
  readonly value: string;
  readonly fraction: number | null;
}) {
  const clamped = fraction === null ? 0 : Math.min(1, Math.max(0, fraction));
  return (
    <li className="flex flex-col gap-1.5">
      <div className="flex items-baseline justify-between gap-3 text-sm">
        <span className="min-w-0 truncate text-foreground">{label}</span>
        <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{value}</span>
      </div>
      <div aria-hidden className="h-1.5 overflow-hidden rounded-full bg-muted/80">
        <div
          className="h-full origin-left rounded-full bg-foreground/70 transition-transform duration-300 ease-out"
          style={{ transform: `scaleX(${clamped})` }}
        />
      </div>
    </li>
  );
}

function ProcessRow({
  row,
  environmentId,
  threadTitles,
}: {
  readonly row: SystemProcessRow;
  readonly environmentId: EnvironmentId;
  readonly threadTitles: ReadonlyMap<string, string>;
}) {
  const m = useMessages();
  const label = row.labelId === "process" && row.name ? row.name : m(PROCESS_LABELS[row.labelId]);
  return (
    <tr className="border-b border-border/40 last:border-b-0">
      <td className="py-2.5 pr-4 pl-4 whitespace-normal">
        <span
          className="block truncate text-foreground"
          style={{ paddingLeft: `${Math.min(row.depth, 4) * 12}px` }}
        >
          {label}
          {row.detail ? <span className="text-muted-foreground"> · {row.detail}</span> : null}
          {row.threadId ? (
            <span className="text-muted-foreground">
              {" · "}
              <Link
                to="/$environmentId/$threadId"
                params={buildThreadRouteParams(
                  scopeThreadRef(environmentId, row.threadId as ThreadId),
                )}
                className="underline-offset-4 hover:text-foreground hover:underline"
              >
                {threadTitles.get(row.threadId) ?? row.threadId}
              </Link>
            </span>
          ) : null}
        </span>
      </td>
      <td className="py-2.5 pr-4 pl-4 text-right whitespace-nowrap text-muted-foreground tabular-nums">
        {formatCpu(row.cpuPercent)}
      </td>
      <td className="py-2.5 pr-4 pl-4 text-right whitespace-nowrap text-muted-foreground tabular-nums">
        {formatBytes(row.rssBytes)}
      </td>
    </tr>
  );
}

/**
 * Live CPU and memory of Ocean itself. Subscribes only while the page is visible: the server
 * samples once a second while a subscriber exists and stops when the last one leaves.
 */
export function UsageSystem({
  environmentId,
  label,
}: {
  readonly environmentId: EnvironmentId;
  readonly label: string | null;
}) {
  const gt = useGT();
  const visible = useSyncExternalStore(subscribeToVisibility, isDocumentVisible, () => true);
  const telemetry = useResourceTelemetry(visible ? environmentId : null);
  const host = useHostResources(visible ? environmentId : null);
  const threadShells = useQuietThreadShells();
  const threadTitles = new Map(
    threadShells
      .filter((shell) => shell.environmentId === environmentId)
      .map((shell) => [shell.id, shell.title] as const),
  );
  const [retrying, setRetrying] = useState(false);
  const snapshot = telemetry.data;
  const monitorStatus = snapshot?.health.native.status ?? null;
  const unavailable =
    monitorStatus === "unavailable" || monitorStatus === "stopped" || monitorStatus === "degraded";
  const rows = snapshot ? systemUsageRows(snapshot) : [];
  const total = rows.find((row) => row.id === "total");
  const processRows = snapshot ? systemProcessRows(snapshot) : [];
  const shownProcessRows = processRows.slice(0, MAX_PROCESS_ROWS);
  const hiddenProcessCount = processRows.length - shownProcessRows.length;
  const hostCpuPercent =
    host?.cpuUtilization === null || host === null ? null : host.cpuUtilization * 100;
  const hostMemoryUsed = host === null ? null : host.totalMemoryBytes - host.availableMemoryBytes;

  const retry = () => {
    setRetrying(true);
    void telemetry.retry().then(
      () => setRetrying(false),
      () => setRetrying(false),
    );
  };

  return (
    <section
      aria-label={label ?? gt("Machine usage")}
      aria-busy={telemetry.isPending}
      className="flex flex-col gap-5 rounded-2xl border border-border/60 bg-card/50 p-5 shadow-xs"
    >
      {label ? <h2 className="text-sm font-medium text-foreground">{label}</h2> : null}
      {telemetry.error && !snapshot ? (
        <div className="flex flex-wrap items-center justify-between gap-3 text-sm text-muted-foreground">
          <span>{gt("Live usage is unavailable right now.")}</span>
          <Button size="xs" variant="outline" disabled={retrying} onClick={retry}>
            {gt("Try again")}
          </Button>
        </div>
      ) : !snapshot || !total ? (
        <div className="flex flex-col gap-3">
          <Skeleton className="h-9 w-48" />
          <Skeleton className="h-16 w-full" />
        </div>
      ) : (
        <>
          <div className="flex flex-wrap items-end gap-x-10 gap-y-3">
            <Metric label={gt("CPU")} value={formatCpu(total.cpuPercent)} />
            <Metric label={gt("Memory")} value={formatBytes(total.rssBytes)} />
            <span className="ms-auto text-xs text-muted-foreground">
              {gt("100% is one CPU core")}
            </span>
          </div>
          {host && hostMemoryUsed !== null ? (
            <ul className="flex flex-col gap-3" aria-label={gt("Whole machine")}>
              <HostMeter
                label={gt("Machine CPU")}
                value={hostCpuPercent === null ? gt("Unknown") : formatCpu(hostCpuPercent)}
                fraction={host.cpuUtilization}
              />
              <HostMeter
                label={gt("Machine memory")}
                value={`${formatBytes(hostMemoryUsed)} / ${formatBytes(host.totalMemoryBytes)}`}
                fraction={host.totalMemoryBytes > 0 ? hostMemoryUsed / host.totalMemoryBytes : null}
              />
            </ul>
          ) : null}
          <div className="flex flex-col gap-2">
            <h3 className="text-sm font-medium text-foreground">{gt("Processes")}</h3>
            <div className="overflow-x-auto rounded-xl border border-border/60 bg-background/60">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-border/60 bg-muted/30 text-right text-xs text-muted-foreground">
                    <th className="py-2.5 pr-4 pl-4 text-left font-medium">{gt("Process")}</th>
                    <th className="py-2.5 pr-4 pl-4 font-medium">{gt("CPU")}</th>
                    <th className="py-2.5 pr-4 pl-4 font-medium">{gt("Memory")}</th>
                  </tr>
                </thead>
                <tbody>
                  {shownProcessRows.map((row) => (
                    <ProcessRow
                      key={row.key}
                      row={row}
                      environmentId={environmentId}
                      threadTitles={threadTitles}
                    />
                  ))}
                  {hiddenProcessCount > 0 ? (
                    <tr>
                      <td colSpan={3} className="py-2.5 pr-4 pl-4 text-xs text-muted-foreground">
                        {gt("+{count} more processes", { count: hiddenProcessCount })}
                      </td>
                    </tr>
                  ) : null}
                </tbody>
              </table>
            </div>
            <p className="text-xs text-muted-foreground">
              {gt(
                "Providers that run in-process, such as api, are part of the Ocean server process.",
              )}
            </p>
          </div>
          {unavailable ? (
            <div className="flex flex-wrap items-center justify-between gap-3 text-xs text-muted-foreground">
              <span>{gt("The resource monitor is not responding. Figures may be stale.")}</span>
              <Button size="xs" variant="outline" disabled={retrying} onClick={retry}>
                {gt("Restart monitor")}
              </Button>
            </div>
          ) : null}
        </>
      )}
    </section>
  );
}
