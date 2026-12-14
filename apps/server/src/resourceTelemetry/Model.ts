import type {
  DesktopHostTelemetrySnapshot,
  ResourceMonitorProcessSample,
  ResourceMonitorSnapshotEvent,
  ResourceTelemetryAggregate,
  ResourceTelemetryProcess,
  ResourceTelemetryProcessAttribution,
  ResourceTelemetryProcessCategory,
} from "@ocean/contracts";
import type { SpawnedProcessAttribution } from "@ocean/provider-core/server/processAttribution";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";

const MAX_DELTA_INTERVAL_MS = 30_000;
const DESKTOP_SHELL_IDENTITY_TOLERANCE_MS = 2_000;

export interface ProcessState {
  readonly process: ResourceTelemetryProcess;
  readonly sampledAtMs: number;
}

export interface GroupCounters {
  readonly cpuTimeMs: number;
  readonly ioReadBytes: number;
  readonly ioWriteBytes: number;
  readonly processStarts: number;
  readonly processExits: number;
}

export interface TelemetryCounters {
  readonly backend: GroupCounters;
  readonly desktopShell: GroupCounters;
  readonly monitor: GroupCounters;
  readonly allOcean: GroupCounters;
}

export interface ProcessDelta {
  readonly identityKey: string;
  readonly category: ResourceTelemetryProcessCategory;
  readonly cpuTimeMs: number;
  readonly ioReadBytes: number;
  readonly ioWriteBytes: number;
}

export interface MergeProcessesInput {
  readonly serverPid: number;
  readonly sidecarPid: Option.Option<number>;
  readonly fallbackSampledAtMs: number;
  readonly nativeSnapshot: Option.Option<ResourceMonitorSnapshotEvent>;
  readonly desktopSnapshot: Option.Option<DesktopHostTelemetrySnapshot>;
  /** Desktop shell roots; their descendants (other than the server's own tree) are desktop-shell. */
  readonly desktopShellPids?: ReadonlySet<number>;
  readonly desktopShellStartTimes?: ReadonlyMap<number, number>;
  /** Spawned provider roots recorded for pid-to-thread attribution; descendants inherit the nearest attributed ancestor. */
  readonly attributions?: readonly SpawnedProcessAttribution[];
  readonly previous: ReadonlyMap<string, ProcessState>;
  readonly counters: TelemetryCounters;
  readonly updatePrevious: boolean;
  readonly accumulateCounters?: boolean;
}

export interface MergeProcessesResult {
  readonly sampledAtMs: number;
  readonly processes: ReadonlyArray<ResourceTelemetryProcess>;
  readonly previous: ReadonlyMap<string, ProcessState>;
  readonly counters: TelemetryCounters;
  readonly groups: {
    readonly backend: ResourceTelemetryAggregate;
    readonly desktopShell: ResourceTelemetryAggregate;
    readonly monitor: ResourceTelemetryAggregate;
    readonly allOcean: ResourceTelemetryAggregate;
  };
  readonly deltas: ReadonlyArray<ProcessDelta>;
}

const emptyGroupCounters = (): GroupCounters => ({
  cpuTimeMs: 0,
  ioReadBytes: 0,
  ioWriteBytes: 0,
  processStarts: 0,
  processExits: 0,
});

export const emptyTelemetryCounters = (): TelemetryCounters => ({
  backend: emptyGroupCounters(),
  desktopShell: emptyGroupCounters(),
  monitor: emptyGroupCounters(),
  allOcean: emptyGroupCounters(),
});

export function processIdentityKey(pid: number, startTimeMs: number): string {
  return `${pid}:${startTimeMs}`;
}

function finiteNonNegative(value: number): number {
  return Number.isFinite(value) ? Math.max(0, value) : 0;
}

function categoryGroup(
  category: ResourceTelemetryProcessCategory,
): "backend" | "desktopShell" | "monitor" {
  if (category === "resource-monitor") return "monitor";
  if (category === "desktop-shell") return "desktopShell";
  return "backend";
}

function processDepths(
  processes: ReadonlyArray<ResourceMonitorProcessSample>,
  roots: ReadonlySet<number>,
): ReadonlyMap<number, number> {
  const childrenByParent = new Map<number, number[]>();
  for (const process of processes) {
    const children = childrenByParent.get(process.ppid) ?? [];
    children.push(process.pid);
    childrenByParent.set(process.ppid, children);
  }

  const depths = new Map<number, number>();
  const queue = [...roots].map((pid) => ({ pid, depth: 0 }));
  while (queue.length > 0) {
    const current = queue.shift();
    if (!current || depths.has(current.pid)) continue;
    depths.set(current.pid, current.depth);
    for (const childPid of childrenByParent.get(current.pid) ?? []) {
      queue.push({ pid: childPid, depth: current.depth + 1 });
    }
  }
  return depths;
}

function isDesktopShellDescendant(
  pid: number,
  processesByPid: ReadonlyMap<number, { readonly ppid: number }>,
  shellPids: ReadonlySet<number>,
  serverPid: number,
): boolean {
  const visited = new Set<number>();
  let currentPid = pid;
  while (!visited.has(currentPid)) {
    visited.add(currentPid);
    // The backend's children belong to the backend even when the desktop shell launched it.
    if (currentPid === serverPid) return false;
    if (shellPids.has(currentPid)) return true;
    const current = processesByPid.get(currentPid);
    if (!current || current.ppid <= 0 || current.ppid === currentPid) return false;
    currentPid = current.ppid;
  }
  return false;
}

function orderProcessTree(
  processes: ReadonlyArray<ResourceTelemetryProcess>,
  rootPids: ReadonlyArray<number>,
): ReadonlyArray<ResourceTelemetryProcess> {
  const processesByPid = new Map(processes.map((process) => [process.identity.pid, process]));
  const childrenByParent = new Map<number, ResourceTelemetryProcess[]>();
  for (const process of processes) {
    const children = childrenByParent.get(process.ppid) ?? [];
    children.push(process);
    childrenByParent.set(process.ppid, children);
  }
  for (const children of childrenByParent.values()) {
    children.sort((left, right) => left.identity.pid - right.identity.pid);
  }

  const ordered: ResourceTelemetryProcess[] = [];
  const visited = new Set<number>();
  const visit = (process: ResourceTelemetryProcess): void => {
    if (visited.has(process.identity.pid)) return;
    visited.add(process.identity.pid);
    ordered.push(process);
    for (const child of childrenByParent.get(process.identity.pid) ?? []) {
      visit(child);
    }
  };

  for (const rootPid of rootPids) {
    const root = processesByPid.get(rootPid);
    if (root) visit(root);
  }
  for (const process of processes.toSorted(
    (left, right) => left.depth - right.depth || left.identity.pid - right.identity.pid,
  )) {
    visit(process);
  }
  return ordered;
}

function delta(input: {
  readonly current: number;
  readonly previous: number;
  readonly elapsedMs: number;
}): number {
  if (
    input.elapsedMs <= 0 ||
    input.elapsedMs > MAX_DELTA_INTERVAL_MS ||
    input.current < input.previous
  ) {
    return 0;
  }
  return input.current - input.previous;
}

function incrementCounters(counters: GroupCounters, update: Partial<GroupCounters>): GroupCounters {
  return {
    cpuTimeMs: counters.cpuTimeMs + (update.cpuTimeMs ?? 0),
    ioReadBytes: counters.ioReadBytes + (update.ioReadBytes ?? 0),
    ioWriteBytes: counters.ioWriteBytes + (update.ioWriteBytes ?? 0),
    processStarts: counters.processStarts + (update.processStarts ?? 0),
    processExits: counters.processExits + (update.processExits ?? 0),
  };
}

function applyLifecycleCounters(input: {
  readonly counters: TelemetryCounters;
  readonly deltas: ReadonlyArray<ProcessDelta>;
  readonly current: ReadonlyMap<string, ProcessState>;
  readonly previous: ReadonlyMap<string, ProcessState>;
}): TelemetryCounters {
  let backend = input.counters.backend;
  let desktopShell = input.counters.desktopShell;
  let monitor = input.counters.monitor;
  let allOcean = input.counters.allOcean;
  for (const processDelta of input.deltas) {
    const group = categoryGroup(processDelta.category);
    switch (group) {
      case "backend":
        backend = incrementCounters(backend, processDelta);
        break;
      case "desktopShell":
        desktopShell = incrementCounters(desktopShell, processDelta);
        break;
      case "monitor":
        monitor = incrementCounters(monitor, processDelta);
        break;
    }
    allOcean = incrementCounters(allOcean, processDelta);
  }

  for (const [identityKey, current] of input.current) {
    if (input.previous.has(identityKey)) continue;
    const group = categoryGroup(current.process.category);
    switch (group) {
      case "backend":
        backend = incrementCounters(backend, { processStarts: 1 });
        break;
      case "desktopShell":
        desktopShell = incrementCounters(desktopShell, { processStarts: 1 });
        break;
      case "monitor":
        monitor = incrementCounters(monitor, { processStarts: 1 });
        break;
    }
    allOcean = incrementCounters(allOcean, { processStarts: 1 });
  }

  for (const [identityKey, previous] of input.previous) {
    if (input.current.has(identityKey)) continue;
    const group = categoryGroup(previous.process.category);
    switch (group) {
      case "backend":
        backend = incrementCounters(backend, { processExits: 1 });
        break;
      case "desktopShell":
        desktopShell = incrementCounters(desktopShell, { processExits: 1 });
        break;
      case "monitor":
        monitor = incrementCounters(monitor, { processExits: 1 });
        break;
    }
    allOcean = incrementCounters(allOcean, { processExits: 1 });
  }

  return { backend, desktopShell, monitor, allOcean };
}

function aggregate(
  processes: ReadonlyArray<ResourceTelemetryProcess>,
  counters: GroupCounters,
): ResourceTelemetryAggregate {
  return {
    processCount: processes.length,
    currentCpuPercent: processes.reduce((total, process) => total + process.cpuPercent, 0),
    cpuTimeMs: counters.cpuTimeMs,
    currentRssBytes: processes.reduce((total, process) => total + process.residentBytes, 0),
    peakRssBytes: processes.reduce((total, process) => total + process.peakResidentBytes, 0),
    ioReadBytes: counters.ioReadBytes,
    ioWriteBytes: counters.ioWriteBytes,
    ioReadBytesPerSecond: processes.reduce(
      (total, process) => total + process.ioReadBytesPerSecond,
      0,
    ),
    ioWriteBytesPerSecond: processes.reduce(
      (total, process) => total + process.ioWriteBytesPerSecond,
      0,
    ),
    processStarts: counters.processStarts,
    processExits: counters.processExits,
  };
}

/**
 * Attributes each process to the nearest recorded spawn root on its ancestor chain (itself
 * included). Roots whose pid no longer appears in the sample attribute nothing, so a stale
 * registration cannot mislabel a reused pid from an unrelated tree.
 */
function resolveProcessAttributions(
  processes: readonly { readonly pid: number; readonly ppid: number }[],
  attributions: readonly SpawnedProcessAttribution[],
): ReadonlyMap<number, ResourceTelemetryProcessAttribution> {
  const roots = new Map(attributions.map((attribution) => [attribution.pid, attribution] as const));
  const result = new Map<number, ResourceTelemetryProcessAttribution>();
  if (roots.size === 0) return result;
  const parentByPid = new Map(processes.map((process) => [process.pid, process.ppid] as const));
  for (const pid of parentByPid.keys()) {
    let current: number | undefined = pid;
    const seen = new Set<number>();
    while (current !== undefined && current > 1 && !seen.has(current)) {
      seen.add(current);
      const root = roots.get(current);
      if (root !== undefined) {
        result.set(pid, {
          threadId: root.threadId,
          ...(root.providerInstanceId === undefined
            ? {}
            : { providerInstanceId: root.providerInstanceId }),
        });
        break;
      }
      current = parentByPid.get(current);
    }
  }
  return result;
}

export function mergeProcesses(input: MergeProcessesInput): MergeProcessesResult {
  const nativeProcesses = Option.match(input.nativeSnapshot, {
    onNone: () => [] as ReadonlyArray<ResourceMonitorProcessSample>,
    onSome: (snapshot) => snapshot.processes,
  });
  const sampledAtMs = Option.match(input.nativeSnapshot, {
    onNone: () =>
      Option.match(input.desktopSnapshot, {
        onNone: () => input.fallbackSampledAtMs,
        onSome: (snapshot) => snapshot.sampledAtUnixMs,
      }),
    onSome: (native) =>
      Option.match(input.desktopSnapshot, {
        onNone: () => native.sampledAtUnixMs,
        onSome: (desktop) => Math.max(native.sampledAtUnixMs, desktop.sampledAtUnixMs),
      }),
  });
  const nativeSampledAtMs = Option.map(
    input.nativeSnapshot,
    (snapshot) => snapshot.sampledAtUnixMs,
  );
  const processes = nativeProcesses;
  const attributionsByPid = resolveProcessAttributions(processes, input.attributions ?? []);
  const processesByPid = new Map(processes.map((process) => [process.pid, process]));
  // A recorded root whose start time no longer matches is a reused PID, not the shell.
  const desktopShellPids = new Set(
    [...(input.desktopShellPids ?? new Set<number>())].filter((pid) => {
      const process = processesByPid.get(pid);
      if (!process) return false;
      const expectedStartTime = input.desktopShellStartTimes?.get(pid);
      return (
        expectedStartTime === undefined ||
        Math.abs(process.startTimeMs - expectedStartTime) <= DESKTOP_SHELL_IDENTITY_TOLERANCE_MS
      );
    }),
  );
  const rootPids = [input.serverPid, ...desktopShellPids];
  const roots = new Set(rootPids);
  const depths = processDepths(processes, roots);
  const childrenByParent = new Map<number, number[]>();
  for (const process of processes) {
    const children = childrenByParent.get(process.ppid) ?? [];
    children.push(process.pid);
    childrenByParent.set(process.ppid, children);
  }

  const nextPrevious = new Map<string, ProcessState>();
  const processDeltas: ProcessDelta[] = [];
  const normalized = processes.map((process): ResourceTelemetryProcess => {
    const identityKey = processIdentityKey(process.pid, process.startTimeMs);
    const previous = input.previous.get(identityKey);
    const counterSampledAtMs = Option.getOrElse(nativeSampledAtMs, () => sampledAtMs);
    const elapsedMs = previous ? counterSampledAtMs - previous.sampledAtMs : 0;
    const cpuTimeDelta = previous
      ? delta({
          current: process.cpuTimeMs,
          previous: previous.process.cpuTimeMs,
          elapsedMs,
        })
      : 0;
    const ioReadDelta = previous
      ? delta({
          current: process.ioReadBytes,
          previous: previous.process.ioReadBytes,
          elapsedMs,
        })
      : 0;
    const ioWriteDelta = previous
      ? delta({
          current: process.ioWriteBytes,
          previous: previous.process.ioWriteBytes,
          elapsedMs,
        })
      : 0;
    const category: ResourceTelemetryProcessCategory =
      process.pid === input.serverPid
        ? "server"
        : Option.contains(input.sidecarPid, process.pid)
          ? "resource-monitor"
          : desktopShellPids.has(process.pid) ||
              isDesktopShellDescendant(
                process.pid,
                processesByPid,
                desktopShellPids,
                input.serverPid,
              )
            ? "desktop-shell"
            : "server-child";
    const firstSeenAt = previous?.process.firstSeenAt ?? DateTime.makeUnsafe(sampledAtMs);
    const preservePreviousRates = !input.updatePrevious && previous !== undefined;
    const cpuPercent = preservePreviousRates
      ? previous.process.cpuPercent
      : previous && elapsedMs > 0 && elapsedMs <= MAX_DELTA_INTERVAL_MS
        ? (cpuTimeDelta / elapsedMs) * 100
        : finiteNonNegative(process.cpuPercent);
    const processAttribution = attributionsByPid.get(process.pid);
    const normalizedProcess: ResourceTelemetryProcess = {
      identity: {
        pid: process.pid,
        startTimeMs: process.startTimeMs,
      },
      ppid: process.ppid,
      childPids: [...(childrenByParent.get(process.pid) ?? [])].toSorted(
        (left, right) => left - right,
      ),
      depth: depths.get(process.pid) ?? 0,
      name: process.name,
      command: process.command,
      status: process.status,
      category,
      ...(processAttribution === undefined ? {} : { attribution: processAttribution }),
      cpuPercent: finiteNonNegative(cpuPercent),
      cpuTimeMs: process.cpuTimeMs,
      residentBytes: process.residentBytes,
      peakResidentBytes: Math.max(process.residentBytes, previous?.process.peakResidentBytes ?? 0),
      virtualBytes: process.virtualBytes,
      ioReadBytes: process.ioReadBytes,
      ioWriteBytes: process.ioWriteBytes,
      ioReadBytesPerSecond: preservePreviousRates
        ? previous.process.ioReadBytesPerSecond
        : elapsedMs > 0
          ? finiteNonNegative((ioReadDelta * 1_000) / elapsedMs)
          : 0,
      ioWriteBytesPerSecond: preservePreviousRates
        ? previous.process.ioWriteBytesPerSecond
        : elapsedMs > 0
          ? finiteNonNegative((ioWriteDelta * 1_000) / elapsedMs)
          : 0,
      ioSemantics: process.ioSemantics,
      runTimeMs: process.runTimeMs,
      firstSeenAt,
      lastSeenAt: DateTime.makeUnsafe(sampledAtMs),
    };
    nextPrevious.set(identityKey, {
      process: normalizedProcess,
      sampledAtMs: counterSampledAtMs,
    });
    processDeltas.push({
      identityKey,
      category,
      cpuTimeMs: cpuTimeDelta,
      ioReadBytes: ioReadDelta,
      ioWriteBytes: ioWriteDelta,
    });
    return normalizedProcess;
  });
  const ordered = orderProcessTree(normalized, rootPids);

  const counters =
    input.updatePrevious && input.accumulateCounters !== false
      ? applyLifecycleCounters({
          counters: input.counters,
          deltas: processDeltas,
          current: nextPrevious,
          previous: input.previous,
        })
      : input.counters;
  const backendProcesses = ordered.filter(
    (process) => categoryGroup(process.category) === "backend",
  );
  const desktopShellProcesses = ordered.filter(
    (process) => categoryGroup(process.category) === "desktopShell",
  );
  const monitorProcesses = ordered.filter(
    (process) => categoryGroup(process.category) === "monitor",
  );

  return {
    sampledAtMs,
    processes: ordered,
    previous: input.updatePrevious ? nextPrevious : input.previous,
    counters,
    groups: {
      backend: aggregate(backendProcesses, counters.backend),
      desktopShell: aggregate(desktopShellProcesses, counters.desktopShell),
      monitor: aggregate(monitorProcesses, counters.monitor),
      allOcean: aggregate(ordered, counters.allOcean),
    },
    deltas: processDeltas,
  };
}
