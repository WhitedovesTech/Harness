import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { T, useGT } from "gt-react";
import { type AccountAction, AccountError } from "@ocean/contracts/account";
import * as Schema from "effect/Schema";
import type { EnvironmentId } from "@ocean/contracts";
import { Button } from "../components/ui/button";
import { Input } from "../components/ui/input";
import { canCheckForTauriUpdates, checkForTauriUpdates } from "../localApi";
import { useAtomCommand } from "../state/use-atom-command";
import { environmentCatalog } from "../connection/catalog";
import {
  accountAction,
  getAccountHost,
  refreshAccount,
  selectAccountHost,
  useAccountStatus,
  useAccountStatusFor,
} from "./accountSession";

type Mode = "login" | "signup" | "verify" | "forgotPassword" | "resetPassword";
const isAccountError = Schema.is(AccountError);

export function useAccountError() {
  const gt = useGT();
  return (error: unknown) => {
    switch (isAccountError(error) ? error.code : "unavailable") {
      case "unauthorized":
        return gt("Check your email, password, or verification code and try again.");
      case "rate_limited":
        return gt("Too many attempts. Wait a moment and try again.");
      case "conflict":
        return gt("The account state changed. Refresh and try again.");
      case "vault_conflict":
        return gt("The Vault changed on another device. Reload the entries and try again.");
      case "vault_locked":
        return gt("The Vault could not be unlocked. Sign in again with your current password.");
      case "invalid_address":
        return gt(
          "Enter an HTTPS server address, or an HTTP loopback address for local development.",
        );
      case "too_large":
        return gt("The Vault is full. Remove an entry and try again.");
      default:
        return gt("Ocean Control could not complete this request. Try again.");
    }
  };
}

/**
 * Keeps this host's account status fresh for the host-less account screens and
 * reacts to sign-ins made here or on another paired client. Sign-in is optional,
 * so this never blocks the app: children render signed in or out, and even when
 * the account service cannot be reached at all.
 */
export function AccountGate({
  children,
  environmentId,
}: {
  children: ReactNode;
  environmentId?: EnvironmentId | undefined;
}) {
  const status = useAccountStatusFor(environmentId);
  const retryEnvironment = useAtomCommand(environmentCatalog.retryNow, { reportFailure: false });
  const wasSignedOut = useRef(false);
  // oxlint-disable-next-line ocean/no-unreasoned-state-sync -- points the host-less account screens at this host, and observes it from another paired client
  useEffect(() => {
    const previous = getAccountHost();
    selectAccountHost(environmentId);
    const refresh = () => void refreshAccount(environmentId).catch(() => undefined);
    refresh();
    window.addEventListener("focus", refresh);
    const timer = window.setInterval(refresh, 15_000);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", refresh);
      selectAccountHost(previous);
    };
  }, [environmentId]);
  const signedIn = Boolean(status?.profile);
  // A remote host signs in from its own screen (or another device), so reconcile the
  // connection once its status flips instead of waiting for a transport retry.
  // oxlint-disable-next-line ocean/no-unreasoned-state-sync -- reacts to account status read from the host
  useEffect(() => {
    if (status === null) return;
    if (!status.profile) {
      wasSignedOut.current = true;
      return;
    }
    if (!wasSignedOut.current || environmentId === undefined) return;
    wasSignedOut.current = false;
    void retryEnvironment(environmentId);
  }, [status, environmentId, retryEnvironment]);
  // oxlint-disable-next-line ocean/no-unreasoned-state-sync -- the updater can reach Control once the host account is signed in
  useEffect(() => {
    if (signedIn && canCheckForTauriUpdates()) void checkForTauriUpdates(false);
  }, [signedIn]);
  return children;
}

/**
 * The optional sign-in form for a host: shown in Account settings (and where an
 * older host refused this device for being signed out), never as a gate. Renders
 * nothing once signed in.
 */
export function OptionalAccountSignIn({
  environmentId,
}: {
  environmentId?: EnvironmentId | undefined;
}) {
  const gt = useGT();
  const hostStatus = useAccountStatus();
  const environmentStatus = useAccountStatusFor(environmentId);
  const status = environmentId === undefined ? hostStatus : environmentStatus;
  if (status?.profile) return null;
  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">
        {gt(
          "Signing in is optional. Your Ocean account enables synced Vault secrets, device presence and updates; this workspace works without one.",
        )}
      </p>
      {status === null ? (
        <p role="status" className="text-sm text-muted-foreground">
          {gt("Checking your account…")}
        </p>
      ) : status.canManage ? (
        <>
          <AccountPersistenceNotice available={status.sessionPersistenceAvailable} />
          <SignInForm address={status.address} environmentId={environmentId} />
        </>
      ) : (
        <p className="text-sm text-muted-foreground">
          {gt("Ask the host administrator to sign in to Ocean to enable account features.")}
        </p>
      )}
    </div>
  );
}

function AccountPersistenceNotice({ available }: { available: boolean | undefined }) {
  return available === false ? (
    <p className="text-sm text-muted-foreground">
      <T>
        Secure account storage is unavailable on this host. Sign in again after the host restarts.
      </T>
    </p>
  ) : null;
}

function SignInForm({
  address,
  environmentId,
}: {
  address: string;
  environmentId?: EnvironmentId | undefined;
}) {
  const gt = useGT();
  const describeError = useAccountError();
  const [mode, setMode] = useState<Mode>("login");
  const [challenge, setChallenge] = useState<{ id: string; email: string; password?: string }>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [notice, setNotice] = useState<string>();
  const verify = mode === "verify" || mode === "resetPassword";
  const needsPassword = mode === "login" || mode === "signup" || mode === "resetPassword";
  const titles = {
    login: gt("Sign in"),
    signup: gt("Create an account"),
    verify: gt("Verify your email"),
    forgotPassword: gt("Send reset code"),
    resetPassword: gt("Reset password"),
  };
  const changeMode = (next: Mode) => {
    setMode(next);
    setChallenge(undefined);
    setError(undefined);
    setNotice(undefined);
  };

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    const email = challenge?.email ?? String(fields.get("email") ?? "").trim();
    const password = String(fields.get("password") ?? "");
    const code = String(fields.get("code") ?? "");
    let action: AccountAction;
    switch (mode) {
      case "login":
      case "signup":
        action = { _tag: mode, email, password };
        break;
      case "forgotPassword":
        action = { _tag: mode, email };
        break;
      case "verify":
        action = {
          _tag: mode,
          email,
          code,
          challengeId: challenge?.id ?? "",
          password: challenge?.password ?? "",
        };
        break;
      case "resetPassword":
        action = {
          _tag: mode,
          email,
          code,
          challengeId: challenge?.id ?? "",
          newPassword: password,
        };
        break;
    }
    setBusy(true);
    setError(undefined);
    try {
      const result = await accountAction(action, environmentId);
      if (result._tag === "challenge") {
        setChallenge({ id: result.challengeId, email, ...(mode === "signup" ? { password } : {}) });
        setMode(mode === "signup" ? "verify" : "resetPassword");
      } else if (mode === "resetPassword") {
        changeMode("login");
        setNotice(gt("Password reset. Sign in with your new password."));
      } else {
        setChallenge(undefined);
        await refreshAccount(environmentId);
      }
    } catch (cause) {
      setError(describeError(cause));
    }
    setBusy(false);
  }

  return (
    <div className="space-y-5">
      <form key={mode} onSubmit={submit} className="space-y-4">
        {verify ? (
          <p className="text-sm text-muted-foreground">
            <T>Enter the six-digit code sent to your email.</T>
            <br />
            {challenge?.email}
          </p>
        ) : (
          <label className="block space-y-1 text-sm">
            <span>
              <T>Email</T>
            </span>
            <Input name="email" type="email" autoComplete="email" required />
          </label>
        )}
        {verify && (
          <label className="block space-y-1 text-sm">
            <span>
              <T>Verification code</T>
            </span>
            <Input
              name="code"
              inputMode="numeric"
              autoComplete="one-time-code"
              pattern="[0-9]{6}"
              maxLength={6}
              required
            />
          </label>
        )}
        {needsPassword && (
          <label className="block space-y-1 text-sm">
            <span>
              <T>Password</T>
            </span>
            <Input
              name="password"
              type="password"
              autoComplete={mode === "login" ? "current-password" : "new-password"}
              minLength={12}
              maxLength={256}
              required
            />
          </label>
        )}
        {mode === "resetPassword" && (
          <p className="text-sm text-muted-foreground">
            <T>Resetting your password erases the synced Vault.</T>
          </p>
        )}
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
        {notice && (
          <p role="status" className="text-sm">
            {notice}
          </p>
        )}
        <Button type="submit" size="lg" className="w-full" disabled={busy}>
          {titles[mode]}
        </Button>
      </form>
      <div className="-mx-2 flex flex-wrap gap-1">
        {mode === "login" ? (
          <>
            <Button variant="ghost" size="sm" disabled={busy} onClick={() => changeMode("signup")}>
              <T>Create an account</T>
            </Button>
            <Button
              variant="ghost"
              size="sm"
              disabled={busy}
              onClick={() => changeMode("forgotPassword")}
            >
              <T>Forgot password?</T>
            </Button>
          </>
        ) : (
          <Button variant="ghost" size="sm" disabled={busy} onClick={() => changeMode("login")}>
            <T>Back to sign in</T>
          </Button>
        )}
      </div>
      <ControlAddress address={address} environmentId={environmentId} />
    </div>
  );
}

function ControlAddress({
  address,
  signedIn = false,
  environmentId,
}: {
  address: string;
  signedIn?: boolean;
  environmentId?: EnvironmentId | undefined;
}) {
  return (
    <details className="border-t pt-3 text-sm">
      <summary className="cursor-pointer text-muted-foreground">
        <T>Advanced</T>
      </summary>
      <div className="mt-3">
        <ServerAddressForm address={address} signedIn={signedIn} environmentId={environmentId} />
      </div>
    </details>
  );
}

export function ServerAddressForm({
  address,
  signedIn = false,
  environmentId,
}: {
  address: string;
  signedIn?: boolean;
  environmentId?: EnvironmentId | undefined;
}) {
  const describeError = useAccountError();
  const [error, setError] = useState<string>();
  return (
    <form
      className="space-y-2"
      onSubmit={(event) => {
        event.preventDefault();
        const value = String(new FormData(event.currentTarget).get("address") ?? "");
        setError(undefined);
        void accountAction({ _tag: "setAddress", address: value }, environmentId)
          .then(() => refreshAccount(environmentId))
          .catch((cause) => setError(describeError(cause)));
      }}
    >
      <label className="block space-y-1">
        <span>
          <T>Server address</T>
        </span>
        <Input name="address" type="url" defaultValue={address} key={address} required />
      </label>
      <Button type="submit" variant="outline" size="sm">
        {signedIn ? <T>Save and log out</T> : <T>Save</T>}
      </Button>
      {error && (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      )}
    </form>
  );
}
