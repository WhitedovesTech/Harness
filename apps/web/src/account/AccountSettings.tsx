import { useState, type FormEvent } from "react";
import type { AccountAction, AccountResult } from "@ocean/contracts/account";
import { T, useGT } from "gt-react";
import { Button } from "../components/ui/button";
import { Input } from "../components/ui/input";
import { ControlAddress, useAccountError } from "./AccountGate";
import { accountAction, signOut, useAccountStatus } from "./accountSession";

export function AccountSettings() {
  const gt = useGT();
  const describeError = useAccountError();
  const status = useAccountStatus();
  const [devices, setDevices] = useState<Extract<AccountResult, { _tag: "devices" }>["devices"]>();
  const [entries, setEntries] = useState<Extract<AccountResult, { _tag: "vault" }>["entries"]>();
  const [editName, setEditName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [notice, setNotice] = useState<string>();
  if (!status?.profile) return null;

  async function run(action: AccountAction, form?: HTMLFormElement) {
    setBusy(true);
    setError(undefined);
    setNotice(undefined);
    try {
      if (action._tag === "logout") {
        await signOut();
      } else {
        const result = await accountAction(action);
        if (result._tag === "devices") setDevices(result.devices);
        if (result._tag === "vault") setEntries(result.entries);
        if (action._tag === "changePassword") setNotice(gt("Password changed."));
        if (action._tag === "vaultSet") setEditName("");
        form?.reset();
      }
    } catch (cause) {
      setError(describeError(cause));
    }
    setBusy(false);
  }
  const submitPassword = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    void run(
      {
        _tag: "changePassword",
        currentPassword: String(fields.get("current")),
        newPassword: String(fields.get("next")),
      },
      event.currentTarget,
    );
  };
  const submitSecret = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    void run(
      { _tag: "vaultSet", name: editName, value: String(fields.get("value")) },
      event.currentTarget,
    );
  };

  return (
    <div className="max-w-2xl space-y-6">
      <header className="space-y-1">
        <h1 className="text-xl font-semibold">
          <T>Account</T>
        </h1>
        <p>{status.profile.email}</p>
        <p className="text-sm text-muted-foreground">
          {gt("App version {version}", { version: status.appVersion })}
        </p>
      </header>
      {status.canManage && (
        <>
          <section className="space-y-3 border-t pt-4">
            <h2 className="font-medium">
              <T>Devices</T>
            </h2>
            <Button
              variant="outline"
              size="sm"
              disabled={busy}
              onClick={() => void run({ _tag: "devices" })}
            >
              <T>Refresh devices</T>
            </Button>
            {devices && (
              <ul className="space-y-2 text-sm">
                {devices.map((device) => (
                  <li key={device.deviceId}>
                    {device.platform} · {device.os} · {device.appVersion} ·{" "}
                    {new Date(device.lastSeen).toLocaleString()}
                  </li>
                ))}
              </ul>
            )}
          </section>
          <section className="space-y-3 border-t pt-4">
            <h2 className="font-medium">
              <T>Vault</T>
            </h2>
            <Button
              variant="outline"
              size="sm"
              disabled={busy}
              onClick={() => void run({ _tag: "vaultList" })}
            >
              <T>Refresh Vault</T>
            </Button>
            {entries && (
              <ul className="space-y-2">
                {entries.map((entry) => (
                  <li className="flex items-center justify-between gap-4 text-sm" key={entry.name}>
                    <code>{entry.name}</code>
                    <div className="flex gap-2">
                      <Button
                        variant="ghost"
                        size="sm"
                        disabled={busy}
                        onClick={() => setEditName(entry.name)}
                      >
                        <T>Edit</T>
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        disabled={busy}
                        onClick={() => void run({ _tag: "vaultRemove", name: entry.name })}
                      >
                        <T>Remove</T>
                      </Button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
            <form onSubmit={submitSecret} className="space-y-2">
              <label className="block space-y-1 text-sm">
                <span>
                  <T>Secret name</T>
                </span>
                <Input
                  value={editName}
                  onChange={(event) => setEditName(event.currentTarget.value)}
                  pattern="[A-Za-z][A-Za-z0-9_\x2d]{0,63}"
                  required
                />
              </label>
              <label className="block space-y-1 text-sm">
                <span>
                  <T>Secret value</T>
                </span>
                <Input name="value" type="password" autoComplete="off" required />
              </label>
              <Button type="submit" disabled={busy}>
                <T>Save secret</T>
              </Button>
            </form>
          </section>
          <form onSubmit={submitPassword} className="space-y-2 border-t pt-4">
            <h2 className="font-medium">
              <T>Change password</T>
            </h2>
            <label className="block space-y-1 text-sm">
              <span>
                <T>Current password</T>
              </span>
              <Input
                name="current"
                type="password"
                autoComplete="current-password"
                minLength={12}
                maxLength={256}
                required
              />
            </label>
            <label className="block space-y-1 text-sm">
              <span>
                <T>New password</T>
              </span>
              <Input
                name="next"
                type="password"
                autoComplete="new-password"
                minLength={12}
                maxLength={256}
                required
              />
            </label>
            <Button type="submit" variant="outline" disabled={busy}>
              <T>Change password</T>
            </Button>
          </form>
          <ControlAddress address={status.address} signedIn />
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
          <Button variant="outline" disabled={busy} onClick={() => void run({ _tag: "logout" })}>
            <T>Log out</T>
          </Button>
        </>
      )}
    </div>
  );
}
