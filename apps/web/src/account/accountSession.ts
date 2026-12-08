import { useSyncExternalStore } from "react";
import {
  ACCOUNT_PATH,
  AccountError,
  type AccountAction,
  AccountResult,
} from "@ocean/contracts/account";
import * as Schema from "effect/Schema";
import { AsyncResult } from "effect/reactivity";
import type { EnvironmentId } from "@ocean/contracts";
import { runAtomCommand } from "@ocean/client-runtime/state/runtime";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { authEnvironment } from "../state/auth";
import { environmentCatalog } from "../connection/catalog";
import { primaryEnvironmentIdAtom } from "../state/primaryEnvironment";

export interface AccountProfile {
  readonly email: string;
  readonly displayName: string | null;
}

type Status = Extract<AccountResult, { _tag: "status" }>;
interface AccountEntry {
  readonly status: Status | null;
  readonly profile: AccountProfile | null;
  readonly revision: number;
}

// A remote host's sign-in screen can sit inside the primary one, so each host keeps
// its own status instead of sharing one slot.
const entries = new Map<EnvironmentId | undefined, AccountEntry>();
// The host whose account the host-less screens (settings, profile menu) show.
let host: EnvironmentId | undefined;
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};
const notify = () => {
  for (const listener of listeners) listener();
};
const statusOf = (environmentId: EnvironmentId | undefined) =>
  entries.get(environmentId)?.status ?? null;
const profileOf = (environmentId: EnvironmentId | undefined) =>
  entries.get(environmentId)?.profile ?? null;
const decode = Schema.decodeUnknownSync(Schema.Union([AccountResult, AccountError]));

export function useAccountStatus() {
  return useSyncExternalStore(
    subscribe,
    () => statusOf(host),
    () => statusOf(host),
  );
}

export function useAccountProfile(): AccountProfile | null {
  return useSyncExternalStore(
    subscribe,
    () => profileOf(host),
    () => profileOf(host),
  );
}

export function getAccountHost() {
  return host;
}

export function selectAccountHost(environmentId: EnvironmentId | undefined) {
  if (host === environmentId) return;
  host = environmentId;
  notify();
}

export function useAccountStatusFor(environmentId: EnvironmentId | undefined) {
  return useSyncExternalStore(
    subscribe,
    () => statusOf(environmentId),
    () => statusOf(environmentId),
  );
}

function retryWorkspace(environmentId: EnvironmentId | null, action: AccountAction) {
  if (environmentId && (action._tag === "login" || action._tag === "verify")) {
    void runAtomCommand(appAtomRegistry, environmentCatalog.retryNow, environmentId, {
      reportFailure: false,
    });
  }
}

export async function accountAction(action: AccountAction, environmentId = host) {
  if (environmentId) {
    const response = await runAtomCommand(
      appAtomRegistry,
      authEnvironment.performAccount,
      { environmentId, input: action },
      { reportFailure: false },
    );
    if (!AsyncResult.isSuccess(response)) throw new AccountError({ code: "unavailable" });
    if (response.value._tag === "AccountError") throw response.value;
    retryWorkspace(environmentId, action);
    return response.value;
  }
  const response = await fetch(ACCOUNT_PATH, {
    method: "POST",
    credentials: "same-origin",
    redirect: "error",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(action),
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) throw new AccountError({ code: "unavailable" });
  const result = decode(await response.json());
  if (result._tag === "AccountError") throw result;
  retryWorkspace(appAtomRegistry.get(primaryEnvironmentIdAtom), action);
  return result;
}

export async function refreshAccount(environmentId = host) {
  const previous = entries.get(environmentId);
  const revision = (previous?.revision ?? 0) + 1;
  entries.set(environmentId, {
    status: previous?.status ?? null,
    profile: previous?.profile ?? null,
    revision,
  });
  const result = await accountAction({ _tag: "status" }, environmentId);
  if (entries.get(environmentId)?.revision === revision && result._tag === "status") {
    entries.set(environmentId, {
      status: result,
      profile: result.profile ? { email: result.profile.email, displayName: null } : null,
      revision,
    });
    notify();
  }
}

export async function signOut(): Promise<void> {
  await accountAction({ _tag: "logout" });
  await refreshAccount();
}
