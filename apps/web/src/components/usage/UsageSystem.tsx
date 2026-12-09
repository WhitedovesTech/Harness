import type { EnvironmentId } from "@ocean/contracts";
import { msg, useGT, useMessages } from "gt-react";
import { useState, useSyncExternalStore } from "react";

import { formatBytes } from "../../lib/formatBytes";
import { useResourceTelemetry } from "../../lib/resourceTelemetryState";
import { Button } from "../ui/button";
import { Skeleton } from "../ui/skeleton";
import { systemUsageRows, type SystemUsageRow, type SystemUsageRowId } from "./usageSystemRows";

const ROW_LABELS: Record<SystemUsageRowId, string> = {
  total: msg("Ocean total"),
  server: msg("Server"),
  agents: msg("Agents and tools"),
  shell: msg("App window"),
};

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

function ShareRow({ row, totalRss }: { readonly row: SystemUsageRow; readonly totalRss: number }) {
  const m = useMessages();
  const share = totalRss > 0 ? Math.min(1, row.rssBytes / totalRss) : 0;
  return (
    <li className="flex flex-col gap-1.5">
      <div className="flex items-baseline justify-between gap-3 text-sm">
        <span className="min-w-0 truncate text-foreground">{m(ROW_LABELS[row.id])}</span>
        <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
          {formatCpu(row.cpuPercent)} · {formatBytes(row.rssBytes)}
        </span>
      </div>
      <div aria-hidden className="h-1.5 overflow-hidden rounded-full bg-muted/80">
        <div
          className="h-full origin-left rounded-full bg-foreground/70 transition-transform duration-300 ease-out"
          style={{ transform: `scaleX(${share})` }}
        />
      </div>
    </li>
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
  const [retrying, setRetrying] = useState(false);
  const snapshot = telemetry.data;
  const monitorStatus = snapshot?.health.native.status ?? null;
  const unavailable =
    monitorStatus === "unavailable" || monitorStatus === "stopped" || monitorStatus === "degraded";
  const rows = snapshot ? systemUsageRows(snapshot) : [];
  const total = rows.find((row) => row.id === "total");
  const parts = rows.filter((row) => row.id !== "total");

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
          <ul className="flex flex-col gap-4">
            {parts.map((row) => (
              <ShareRow key={row.id} row={row} totalRss={total.rssBytes} />
            ))}
          </ul>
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
