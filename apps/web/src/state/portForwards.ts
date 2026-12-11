import { useAtomValue } from "@effect/atom-react";
import { allowsPreviewTunnel, type DesktopPortForward, type EnvironmentId } from "@ocean/contracts";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { Atom } from "effect/reactivity";
import { msg } from "gt-react";

import type { ConnectionTarget } from "@ocean/client-runtime/connection";

import { m } from "../i18n/messages";
import { environmentAtomList } from "./environmentAtomList";

const EMPTY_FORWARDS: ReadonlyArray<DesktopPortForward> = [];

/** Ports of other environments the desktop app forwards to this machine; empty elsewhere. */
const portForwardsAtom = Atom.make(
  Stream.callback<ReadonlyArray<DesktopPortForward>>(() => Effect.never),
  { initialValue: EMPTY_FORWARDS },
).pipe(Atom.keepAlive, Atom.withLabel("desktop:port-forwards"));

export function usePortForwards(): ReadonlyArray<DesktopPortForward> {
  return AsyncResult.getOrElse(useAtomValue(portForwardsAtom), () => EMPTY_FORWARDS);
}

/** Only the desktop app forwards, and only from environments whose tunnel it may use. */
export const canForwardPorts = (_environment: {
  readonly entry: { readonly target: ConnectionTarget };
  readonly serverConfig: Parameters<typeof allowsPreviewTunnel>[0] | null;
}): boolean => false;

/**
 * Whether the environment runs on another machine. A saved route can still lead back to this
 * computer (its own Tailscale address, a relay), where a forward would only loop.
 */
export type ForwardLocality = "remote" | "local" | "pending" | "unknown";

// Probing needs the desktop app, which no runtime provides any more, so localities stay pending.
const localityResultAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.make(Effect.never).pipe(
    Atom.setIdleTTL(10 * 60_000),
    Atom.withLabel(`desktop:port-forward-locality-probe:${environmentId}`),
  ),
);

const localityAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.make((get): ForwardLocality => {
    const result = get(localityResultAtom(environmentId));
    if (AsyncResult.isSuccess(result)) return result.value;
    return AsyncResult.isFailure(result) ? "unknown" : "pending";
  }).pipe(Atom.withLabel(`desktop:port-forward-locality:${environmentId}`)),
);

const NO_LOCALITY = Atom.make<ForwardLocality>("unknown").pipe(
  Atom.withLabel("desktop:port-forward-locality:none"),
);

/** Pass `null` for an environment the desktop doesn't tunnel to; that one never probes. */
export function useForwardLocality(environmentId: EnvironmentId | null): ForwardLocality {
  return useAtomValue(environmentId === null ? NO_LOCALITY : localityAtom(environmentId));
}

export const forwardLocalitiesAtom = environmentAtomList(
  "desktop:port-forward-localities",
  localityAtom,
);

export const findPortForward = (
  forwards: ReadonlyArray<DesktopPortForward>,
  environmentId: EnvironmentId,
  remotePort: number,
) =>
  forwards.find(
    (forward) => forward.environmentId === environmentId && forward.remotePort === remotePort,
  );

export function forwardPort(
  _environmentId: EnvironmentId,
  _remotePort: number,
): Promise<DesktopPortForward> {
  return Promise.reject(new Error(m(msg("Port forwarding needs the desktop app."))));
}

export function stopPortForward(_environmentId: EnvironmentId, _remotePort: number) {
  return Promise.resolve();
}

/** `url` with its host and port moved to the forward's end on this machine. */
export function forwardedUrl(forward: DesktopPortForward, url?: string): string {
  const local = new URL(url ?? "http://localhost/");
  local.hostname = "localhost";
  local.port = String(forward.localPort);
  return local.toString();
}
