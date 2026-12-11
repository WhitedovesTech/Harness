import type { AccountResult } from "@ocean/contracts/account";
import { useEffect, useState } from "react";
import { useGT } from "gt-react";
import { PlusIcon, RefreshCwIcon } from "lucide-react";

import { AccountPasswordDialog, AccountSecretDialog } from "../../account/AccountDialogs";
import {
  OptionalAccountSignIn,
  ServerAddressForm,
  useAccountError,
} from "../../account/AccountGate";
import {
  accountAction,
  signOut,
  useAccountProfile,
  useAccountStatus,
} from "../../account/accountSession";
import { useStableCallback } from "../../hooks/useStableCallback";
import { formatRelativeTime } from "../../timestampFormat";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { deviceOsLabel } from "./AccountSettingsPanel.logic";
import { SettingsPageContainer, SettingsRow, SettingsSection } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";

type Device = Extract<AccountResult, { _tag: "devices" }>["devices"][number];
type VaultEntry = Extract<AccountResult, { _tag: "vault" }>["entries"][number];

export function AccountSettingsPanel() {
  const gt = useGT();
  const setting = useSearchableSetting();
  const profile = useAccountProfile();
  const status = useAccountStatus();
  return (
    <SettingsPageContainer>
      <SettingsSection id="profile" title={gt("Profile")}>
        {profile === null ? (
          <SettingsRow {...setting("account-profile")} title={gt("Not signed in")} />
        ) : (
          <>
            {profile.displayName === null ? null : (
              <SettingsRow
                {...setting("account-profile")}
                title={gt("Name")}
                control={
                  <span className="text-sm text-muted-foreground">{profile.displayName}</span>
                }
              />
            )}
            <SettingsRow
              {...(profile.displayName === null ? setting("account-profile") : {})}
              title={gt("Email")}
              control={<span className="text-sm text-muted-foreground">{profile.email}</span>}
            />
            {status === null ? null : (
              <SettingsRow
                title={gt("App version")}
                control={<span className="text-sm text-muted-foreground">{status.appVersion}</span>}
              />
            )}
            {status?.sessionPersistenceAvailable === false ? (
              <SettingsRow
                title={gt("Account storage unavailable")}
                description={gt(
                  "Secure account storage is unavailable on this host. Sign in again after the host restarts.",
                )}
              />
            ) : null}
          </>
        )}
      </SettingsSection>
      <AccountSettings />
    </SettingsPageContainer>
  );
}

function AccountSettings() {
  const gt = useGT();
  const describeError = useAccountError();
  const describeErrorStable = useStableCallback(describeError);
  const status = useAccountStatus();
  const canManage = status?.canManage === true;
  const [devices, setDevices] = useState<ReadonlyArray<Device>>();
  const [devicesError, setDevicesError] = useState<string>();
  const [entries, setEntries] = useState<ReadonlyArray<VaultEntry>>();
  const [vaultError, setVaultError] = useState<string>();
  // "" opens the dialog to add a secret; a name opens it to replace that secret's value.
  const [secretEditor, setSecretEditor] = useState<string | null>(null);
  const [passwordOpen, setPasswordOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [logOutError, setLogOutError] = useState<string>();

  const loadDevices = useStableCallback(() => {
    setDevicesError(undefined);
    accountAction({ _tag: "devices" }).then(
      (result) => {
        if (result._tag === "devices") setDevices(result.devices);
      },
      (cause: unknown) => setDevicesError(describeErrorStable(cause)),
    );
  });
  const loadVault = useStableCallback(() => {
    setVaultError(undefined);
    accountAction({ _tag: "vaultList" }).then(
      (result) => {
        if (result._tag === "vault") setEntries(result.entries);
      },
      (cause: unknown) => setVaultError(describeErrorStable(cause)),
    );
  });
  const devicesMissing = canManage && (devices === undefined || devicesError !== undefined);
  const vaultMissing = canManage && (entries === undefined || vaultError !== undefined);
  // The first load can race the host connection and fail. Status refreshes every few seconds
  // and changes identity, so it retries whatever has not loaded without a timer of its own.
  // oxlint-disable-next-line ocean/no-unreasoned-state-sync -- loads the account's devices and Vault from the host when the page opens
  useEffect(() => {
    if (status === null || !status.profile) return;
    if (devicesMissing) loadDevices();
    if (vaultMissing) loadVault();
  }, [status, devicesMissing, vaultMissing, loadDevices, loadVault]);

  if (!status?.profile) {
    return (
      <SettingsSection id="sign-in" title={gt("Ocean account")}>
        <SettingsRow
          title={gt("Sign in")}
          description={gt("Sign in optionally for synced Vault secrets, devices and updates.")}
        >
          <div className="pt-2">
            <OptionalAccountSignIn />
          </div>
        </SettingsRow>
      </SettingsSection>
    );
  }

  async function removeSecret(name: string) {
    setBusy(true);
    try {
      await accountAction({ _tag: "vaultRemove", name });
      loadVault();
    } catch (cause) {
      setVaultError(describeError(cause));
    }
    setBusy(false);
  }

  async function logOut() {
    setBusy(true);
    setLogOutError(undefined);
    try {
      await signOut();
    } catch (cause) {
      setLogOutError(describeError(cause));
      setBusy(false);
    }
  }

  return (
    <>
      {canManage && (
        <>
          <SettingsSection
            id="devices"
            title={gt("Devices")}
            headerAction={
              <Button
                variant="ghost-muted"
                size="icon-sm"
                aria-label={gt("Refresh devices")}
                onClick={loadDevices}
              >
                <RefreshCwIcon />
              </Button>
            }
          >
            {devicesError ? (
              <SettingsRow title={gt("Devices unavailable")} description={devicesError} />
            ) : devices === undefined ? (
              <SettingsRow title={gt("Loading devices…")} />
            ) : (
              devices.map((device) => (
                <SettingsRow
                  key={device.deviceId}
                  title={`${devicePlatformLabel(device.platform, gt)} · ${deviceOsLabel(device.os)}`}
                  description={gt("App {version} · Last seen {time}", {
                    version: device.appVersion,
                    time: lastSeenLabel(device.lastSeen),
                  })}
                  control={
                    device.deviceId === status.deviceId ? (
                      <Badge variant="info" size="lg">
                        {gt("This device")}
                      </Badge>
                    ) : null
                  }
                />
              ))
            )}
          </SettingsSection>

          <SettingsSection
            id="vault"
            title={gt("Vault")}
            headerAction={
              <Button
                variant="outline"
                size="sm"
                disabled={busy}
                onClick={() => setSecretEditor("")}
              >
                <PlusIcon />
                {gt("Add secret")}
              </Button>
            }
          >
            {vaultError ? (
              <SettingsRow title={gt("Vault unavailable")} description={vaultError} />
            ) : entries === undefined ? (
              <SettingsRow title={gt("Loading secrets…")} />
            ) : entries.length === 0 ? (
              <SettingsRow
                title={gt("No secrets yet")}
                description={gt("Add a secret to keep it in your Vault.")}
              />
            ) : (
              entries.map((entry) => (
                <SettingsRow
                  key={entry.name}
                  title={<code className="font-mono text-sm">{entry.name}</code>}
                  description="••••••••••••"
                  control={
                    <div className="flex gap-1">
                      <Button
                        variant="ghost"
                        size="sm"
                        disabled={busy}
                        onClick={() => setSecretEditor(entry.name)}
                      >
                        {gt("Edit")}
                      </Button>
                      <Button
                        variant="ghost-destructive"
                        size="sm"
                        disabled={busy}
                        onClick={() => void removeSecret(entry.name)}
                      >
                        {gt("Remove")}
                      </Button>
                    </div>
                  }
                />
              ))
            )}
          </SettingsSection>

          <SettingsSection id="password" title={gt("Password")}>
            <SettingsRow
              title={gt("Update your password")}
              description={gt("Requires your current password.")}
              control={
                <Button
                  variant="outline"
                  size="sm"
                  disabled={busy}
                  onClick={() => setPasswordOpen(true)}
                >
                  {gt("Change password")}
                </Button>
              }
            />
          </SettingsSection>

          <SettingsSection id="advanced" title={gt("Advanced")}>
            <SettingsRow
              title={gt("Ocean Control address")}
              description={gt("Changing the address signs you out.")}
            >
              <div className="pt-2">
                <ServerAddressForm address={status.address} signedIn />
              </div>
            </SettingsRow>
          </SettingsSection>
        </>
      )}

      <SettingsSection id="log-out" title={gt("Log out")} hideTitle>
        <SettingsRow
          title={gt("Log out")}
          description={gt("Sign out of your Ocean account.")}
          control={
            <Button
              variant="destructive-outline"
              size="sm"
              disabled={busy}
              onClick={() => void logOut()}
            >
              {gt("Log out")}
            </Button>
          }
        >
          {logOutError ? (
            <p role="alert" className="pt-2 text-sm text-destructive">
              {logOutError}
            </p>
          ) : null}
        </SettingsRow>
      </SettingsSection>

      {secretEditor !== null && (
        <AccountSecretDialog
          initialName={secretEditor}
          onClose={() => setSecretEditor(null)}
          onSaved={() => {
            setSecretEditor(null);
            loadVault();
          }}
        />
      )}
      {passwordOpen && <AccountPasswordDialog onClose={() => setPasswordOpen(false)} />}
    </>
  );
}

function devicePlatformLabel(platform: Device["platform"], gt: ReturnType<typeof useGT>): string {
  switch (platform) {
    case "web":
      return gt("Web");
    case "desktop":
      return gt("Desktop");
    case "ios":
      return gt("iOS");
    case "android":
      return gt("Android");
  }
}

function lastSeenLabel(lastSeen: string): string {
  const relative = formatRelativeTime(lastSeen);
  return relative
    ? [relative.value, relative.suffix].filter(Boolean).join(" ")
    : new Date(lastSeen).toLocaleString();
}
