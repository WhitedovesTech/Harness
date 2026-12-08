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
let status: Status | null = null;
let cachedProfile: AccountProfile | null = null;
let requestRevision = 0;
let host: EnvironmentId | undefined;
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};
const snapshot = () => status;
const profileSnapshot = () => cachedProfile;
const decode = Schema.decodeUnknownSync(Schema.Union([AccountResult, AccountError]));

export function useAccountStatus() {
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}

export function useAccountProfile(): AccountProfile | null {
  return useSyncExternalStore(subscribe, profileSnapshot, profileSnapshot);
}

export function selectAccountHost(environmentId: EnvironmentId | undefined) {
  if (host === environmentId) return;
  host = environmentId;
  ++requestRevision;
  status = null;
  cachedProfile = null;
  for (const listener of listeners) listener();
}

export function useAccountStatusFor(environmentId: EnvironmentId | undefined) {
  const value = useAccountStatus();
  return host === environmentId ? value : null;
}

function retryWorkspace(environmentId: EnvironmentId | null, action: AccountAction) {
  if (environmentId && (action._tag === "login" || action._tag === "verify")) {
    void runAtomCommand(appAtomRegistry, environmentCatalog.retryNow, environmentId, {
      reportFailure: false,
    });
  }
}

export async function accountAction(action: AccountAction) {
  const environmentId = host;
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

export async function refreshAccount() {
  const revision = ++requestRevision;
  const result = await accountAction({ _tag: "status" });
  if (revision === requestRevision && result._tag === "status") {
    status = result;
    cachedProfile = result.profile ? { email: result.profile.email, displayName: null } : null;
    for (const listener of listeners) listener();
  }
}

export async function signOut(): Promise<void> {
  await accountAction({ _tag: "logout" });
  await refreshAccount();
}
