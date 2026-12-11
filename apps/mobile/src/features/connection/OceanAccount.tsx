import type { EnvironmentId } from "@ocean/contracts";
import { AccountError, type AccountAction, type AccountResult } from "@ocean/contracts/account";
import { AsyncResult } from "effect/reactivity";
import * as Schema from "effect/Schema";
import { useGT, T } from "gt-react-native";
import { nativeApplicationVersion } from "expo-application";
import { useEffect, useEffectEvent, useState } from "react";
import { Modal, Platform, Pressable, ScrollView, Text, TextInput, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { loadOrCreateAgentAwarenessDeviceId } from "../../persistence/imperative";
import { selectAccountGateEnvironment } from "./OceanAccount.logic";
import { authEnvironment } from "../../state/auth";
import { useAtomCommand } from "../../state/use-atom-command";
import { useWorkspaceEnvironments } from "../../state/workspace";
import { useRetryEnvironment } from "./useRetryEnvironment";

type Status = Extract<AccountResult, { _tag: "status" }>;
type Mode = "login" | "signup" | "verify" | "forgotPassword" | "resetPassword";
const isAccountError = Schema.is(AccountError);

function useAccountError() {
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

export function OceanAccountGate() {
  const environments = useWorkspaceEnvironments().filter((environment) => environment.isEnabled);
  const [dismissed, setDismissed] = useState<ReadonlySet<EnvironmentId>>(() => new Set());
  // Only an older host that refused this device because it is signed out gets a
  // sign-in sheet. Current hosts serve paired devices without a Control account,
  // so sign-in stays available from Account settings instead of blocking here.
  const environment = selectAccountGateEnvironment(environments, dismissed);
  return (
    <>
      {environments
        .filter((host) => host.connectionState === "connected")
        .map((host) => (
          <AccountHeartbeat key={host.environmentId} environmentId={host.environmentId} />
        ))}
      {environment && (
        <OceanAccount
          key={environment.environmentId}
          environmentId={environment.environmentId}
          gate
          onDismiss={() =>
            setDismissed((current) =>
              current.has(environment.environmentId)
                ? current
                : new Set(current).add(environment.environmentId),
            )
          }
        />
      )}
    </>
  );
}

function AccountHeartbeat({ environmentId }: { environmentId: EnvironmentId }) {
  const perform = useAtomCommand(authEnvironment.performAccount, { reportFailure: false });
  const send = useEffectEvent(async () => {
    if (Platform.OS !== "ios" && Platform.OS !== "android") return;
    const deviceId = await loadOrCreateAgentAwarenessDeviceId().catch(() => undefined);
    if (!deviceId) return;
    await perform({
      environmentId,
      input: {
        _tag: "heartbeat",
        device: {
          deviceId,
          os: String(Platform.Version),
          platform: Platform.OS,
          appVersion: nativeApplicationVersion ?? "0.0.0",
        },
      },
    });
  });
  // oxlint-disable-next-line ocean/no-unreasoned-state-sync -- sends device presence while the environment is connected
  useEffect(() => {
    void send();
    const interval = setInterval(() => void send(), 15 * 60_000);
    return () => clearInterval(interval);
  }, []);
  return null;
}

export function OceanAccount({
  environmentId,
  gate = false,
  onDismiss,
}: {
  environmentId: EnvironmentId;
  gate?: boolean;
  /** Dismisses the gate sheet; the account stays reachable from Account settings. */
  onDismiss?: () => void;
}) {
  const gt = useGT();
  const describeError = useAccountError();
  const perform = useAtomCommand(authEnvironment.performAccount, { reportFailure: false });
  const retry = useRetryEnvironment();
  const [status, setStatus] = useState<Status>();
  const [mode, setMode] = useState<Mode>("login");
  const [challengeId, setChallengeId] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const refresh = useEffectEvent(async () => {
    const result = await perform({ environmentId, input: { _tag: "status" } });
    if (AsyncResult.isSuccess(result) && result.value._tag === "status") setStatus(result.value);
  });
  // oxlint-disable-next-line ocean/no-unreasoned-state-sync -- the account can change on the host or another paired client
  useEffect(() => {
    queueMicrotask(() => void refresh());
    const timer = setInterval(() => void refresh(), 10_000);
    return () => clearInterval(timer);
  }, []);

  async function performAction(input: AccountAction) {
    setBusy(true);
    setError(undefined);
    const result = await perform({ environmentId, input }).catch(() => null);
    if (!result || !AsyncResult.isSuccess(result) || result.value._tag === "AccountError") {
      setError(describeError(result && AsyncResult.isSuccess(result) ? result.value : undefined));
      setBusy(false);
      return;
    }
    if (result.value._tag === "challenge") {
      setChallengeId(result.value.challengeId);
      setMode(input._tag === "signup" ? "verify" : "resetPassword");
      if (input._tag !== "signup") setPassword("");
      setBusy(false);
      return;
    }
    setMode("login");
    setPassword("");
    setCode("");
    const refreshed = await perform({ environmentId, input: { _tag: "status" } }).catch(() => null);
    if (refreshed && AsyncResult.isSuccess(refreshed) && refreshed.value._tag === "status")
      setStatus(refreshed.value);
    if (input._tag === "login" || input._tag === "verify") void retry(environmentId);
    setBusy(false);
  }

  const submit = () => {
    const address = email.trim();
    switch (mode) {
      case "login":
      case "signup":
        return performAction({ _tag: mode, email: address, password });
      case "forgotPassword":
        return performAction({ _tag: mode, email: address });
      case "verify":
        return performAction({ _tag: mode, email: address, code, challengeId, password });
      case "resetPassword":
        return performAction({
          _tag: mode,
          email: address,
          code,
          challengeId,
          newPassword: password,
        });
    }
  };

  if (!status || (gate && status.profile)) return null;
  const enterCode = mode === "verify" || mode === "resetPassword";
  const enterPassword = mode === "login" || mode === "signup" || mode === "resetPassword";
  const labels = {
    login: gt("Sign in"),
    signup: gt("Create an account"),
    verify: gt("Verify your email"),
    forgotPassword: gt("Send reset code"),
    resetPassword: gt("Reset password"),
  };
  const form = (
    <View className="gap-4 rounded-xl border border-border bg-card p-5">
      <Text className="text-lg font-semibold text-foreground">
        <T>Ocean account</T>
      </Text>
      {status.sessionPersistenceAvailable === false && (status.profile || status.canManage) && (
        <Text className="text-sm text-muted-foreground">
          <T>
            Secure account storage is unavailable on this host. Sign in again after the host
            restarts.
          </T>
        </Text>
      )}
      {status.profile ? (
        <>
          <Text className="text-foreground">{status.profile.email}</Text>
          <Text className="text-sm text-muted-foreground">
            {gt("App version {version}", { version: status.appVersion })}
          </Text>
          {status.canManage && (
            <AccountManagement
              environmentId={environmentId}
              address={status.address}
              onRefresh={refresh}
            />
          )}
          {status.canManage && (
            <AccountButton
              label={gt("Log out")}
              disabled={busy}
              onPress={() => void performAction({ _tag: "logout" })}
            />
          )}
        </>
      ) : status.canManage ? (
        <>
          {enterCode ? (
            <>
              <Text className="text-muted-foreground">
                <T>Enter the six-digit code sent to your email.</T>
              </Text>
              <TextInput
                className="rounded-lg border border-border px-3 py-2 text-foreground"
                accessibilityLabel={gt("Verification code")}
                value={code}
                onChangeText={setCode}
                inputMode="numeric"
                autoComplete="one-time-code"
                maxLength={6}
              />
            </>
          ) : (
            <TextInput
              className="rounded-lg border border-border px-3 py-2 text-foreground"
              accessibilityLabel={gt("Email")}
              placeholder={gt("Email")}
              value={email}
              onChangeText={setEmail}
              autoCapitalize="none"
              autoComplete="email"
              inputMode="email"
            />
          )}
          {enterPassword && (
            <TextInput
              className="rounded-lg border border-border px-3 py-2 text-foreground"
              accessibilityLabel={gt("Password")}
              placeholder={gt("Password")}
              value={password}
              onChangeText={setPassword}
              autoCapitalize="none"
              secureTextEntry
              autoComplete={mode === "login" ? "current-password" : "new-password"}
              maxLength={256}
            />
          )}
          {mode === "resetPassword" && (
            <Text className="text-muted-foreground">
              <T>Resetting your password erases the synced Vault.</T>
            </Text>
          )}
          <AccountButton
            label={labels[mode]}
            disabled={
              busy ||
              !email.trim() ||
              (enterPassword && password.length < 12) ||
              (enterCode && !/^\d{6}$/.test(code))
            }
            onPress={() => void submit()}
          />
          {mode === "login" ? (
            <>
              <AccountButton
                label={gt("Create an account")}
                disabled={busy}
                onPress={() => setMode("signup")}
              />
              <AccountButton
                label={gt("Forgot password?")}
                disabled={busy}
                onPress={() => setMode("forgotPassword")}
              />
            </>
          ) : (
            <AccountButton
              label={gt("Back to sign in")}
              disabled={busy}
              onPress={() => {
                setMode("login");
                setPassword("");
                setCode("");
                setError(undefined);
              }}
            />
          )}
          <ControlAddressSection
            address={status.address}
            signedIn={false}
            onSave={(nextAddress) => performAction({ _tag: "setAddress", address: nextAddress })}
          />
        </>
      ) : (
        <Text className="text-muted-foreground">
          <T>Ask the host administrator to sign in to Ocean.</T>
        </Text>
      )}
      {!status.profile && (
        <Text className="text-sm text-muted-foreground">
          <T>
            Signing in is optional. This workspace works without an Ocean account; sign in any time
            from Account settings.
          </T>
        </Text>
      )}
      {gate && !status.profile && onDismiss && (
        <AccountButton
          label={gt("Continue without signing in")}
          disabled={busy}
          onPress={onDismiss}
        />
      )}
      {error && (
        <Text accessibilityRole="alert" className="text-destructive">
          {error}
        </Text>
      )}
    </View>
  );
  return gate ? (
    <Modal visible animationType="fade" onRequestClose={() => onDismiss?.()}>
      <SafeAreaView className="flex-1 bg-sheet">
        <ScrollView
          contentContainerClassName="flex-grow justify-center p-6"
          keyboardShouldPersistTaps="handled"
        >
          {form}
        </ScrollView>
      </SafeAreaView>
    </Modal>
  ) : (
    form
  );
}

function AccountManagement({
  environmentId,
  address,
  onRefresh,
}: {
  environmentId: EnvironmentId;
  address: string;
  onRefresh: () => Promise<void>;
}) {
  const gt = useGT();
  const describeError = useAccountError();
  const perform = useAtomCommand(authEnvironment.performAccount, { reportFailure: false });
  const [panel, setPanel] = useState<"vault" | "devices" | "password">();
  const [vault, setVault] = useState<Extract<AccountResult, { _tag: "vault" }>["entries"]>([]);
  const [devices, setDevices] = useState<Extract<AccountResult, { _tag: "devices" }>["devices"]>(
    [],
  );
  const [name, setName] = useState("");
  const [value, setValue] = useState("");
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<string>();
  const inputStyle = "rounded-lg border border-border px-3 py-2 text-foreground";

  async function run(input: AccountAction) {
    setBusy(true);
    setFeedback(undefined);
    const result = await perform({ environmentId, input }).catch(() => null);
    if (!result || !AsyncResult.isSuccess(result) || result.value._tag === "AccountError") {
      setFeedback(
        describeError(result && AsyncResult.isSuccess(result) ? result.value : undefined),
      );
      setBusy(false);
      return;
    }
    if (result.value._tag === "vault") setVault(result.value.entries);
    if (result.value._tag === "devices") setDevices(result.value.devices);
    if (input._tag === "changePassword") {
      setCurrent("");
      setNext("");
      setFeedback(gt("Password changed."));
    }
    if (input._tag === "vaultSet") {
      setName("");
      setValue("");
    }
    setBusy(false);
  }

  return (
    <View className="gap-3">
      <View className="flex-row flex-wrap gap-2">
        <AccountButton
          label={gt("Vault")}
          disabled={busy}
          onPress={() => {
            setPanel("vault");
            void run({ _tag: "vaultList" });
          }}
        />
        <AccountButton
          label={gt("Devices")}
          disabled={busy}
          onPress={() => {
            setPanel("devices");
            void run({ _tag: "devices" });
          }}
        />
        <AccountButton
          label={gt("Change password")}
          disabled={busy}
          onPress={() => {
            setPanel("password");
            setFeedback(undefined);
          }}
        />
      </View>
      {panel === "devices" &&
        devices.map((device) => (
          <Text key={device.deviceId} className="text-foreground">
            {device.platform} · {device.os} · {device.appVersion} ·{" "}
            {new Date(device.lastSeen).toLocaleString()}
          </Text>
        ))}
      {panel === "vault" && (
        <>
          {vault.map((entry) => (
            <View className="flex-row items-center justify-between gap-2" key={entry.name}>
              <Text className="flex-1 text-foreground">{entry.name}</Text>
              <AccountButton
                label={gt("Edit")}
                disabled={busy}
                onPress={() => {
                  setName(entry.name);
                  setValue("");
                }}
              />
              <AccountButton
                label={gt("Remove")}
                disabled={busy}
                onPress={() => void run({ _tag: "vaultRemove", name: entry.name })}
              />
            </View>
          ))}
          <TextInput
            className={inputStyle}
            accessibilityLabel={gt("Secret name")}
            placeholder={gt("Secret name")}
            value={name}
            onChangeText={setName}
            autoCapitalize="none"
            maxLength={64}
          />
          <TextInput
            className={inputStyle}
            accessibilityLabel={gt("Secret value")}
            placeholder={gt("Secret value")}
            value={value}
            onChangeText={setValue}
            secureTextEntry
            autoComplete="off"
          />
          <AccountButton
            label={gt("Save secret")}
            disabled={busy || !/^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(name) || !value.trim()}
            onPress={() => void run({ _tag: "vaultSet", name, value })}
          />
        </>
      )}
      {panel === "password" && (
        <>
          <TextInput
            className={inputStyle}
            accessibilityLabel={gt("Current password")}
            placeholder={gt("Current password")}
            value={current}
            onChangeText={setCurrent}
            secureTextEntry
            autoComplete="current-password"
            maxLength={256}
          />
          <TextInput
            className={inputStyle}
            accessibilityLabel={gt("New password")}
            placeholder={gt("New password")}
            value={next}
            onChangeText={setNext}
            secureTextEntry
            autoComplete="new-password"
            maxLength={256}
          />
          <AccountButton
            label={gt("Change password")}
            disabled={busy || current.length < 12 || next.length < 12}
            onPress={() =>
              void run({ _tag: "changePassword", currentPassword: current, newPassword: next })
            }
          />
        </>
      )}
      {feedback && (
        <Text accessibilityLiveRegion="polite" className="text-muted-foreground">
          {feedback}
        </Text>
      )}
      <ControlAddressSection
        address={address}
        signedIn
        onSave={async (nextAddress) => {
          await run({ _tag: "setAddress", address: nextAddress });
          await onRefresh();
        }}
      />
    </View>
  );
}

function ControlAddressSection({
  address,
  signedIn,
  onSave,
}: {
  address: string;
  signedIn: boolean;
  onSave: (address: string) => Promise<void>;
}) {
  const gt = useGT();
  const [expanded, setExpanded] = useState(false);
  const [draft, setDraft] = useState(address);
  const [busy, setBusy] = useState(false);
  const [prevAddress, setPrevAddress] = useState(address);
  if (prevAddress !== address) {
    setPrevAddress(address);
    setDraft(address);
  }
  return (
    <View className="gap-2 border-t border-border pt-3">
      <Pressable accessibilityRole="button" onPress={() => setExpanded((current) => !current)}>
        <Text className="text-sm text-muted-foreground">
          {expanded ? gt("Hide advanced") : gt("Advanced")}
        </Text>
      </Pressable>
      {expanded && (
        <View className="gap-2">
          <Text className="text-sm text-foreground">
            <T>Server address</T>
          </Text>
          <TextInput
            className="rounded-lg border border-border px-3 py-2 text-foreground"
            accessibilityLabel={gt("Server address")}
            value={draft}
            onChangeText={setDraft}
            autoCapitalize="none"
            autoCorrect={false}
            inputMode="url"
          />
          <AccountButton
            label={signedIn ? gt("Save and log out") : gt("Save")}
            disabled={busy || !draft.trim()}
            onPress={() => {
              setBusy(true);
              void onSave(draft).finally(() => setBusy(false));
            }}
          />
        </View>
      )}
    </View>
  );
}

function AccountButton({
  label,
  onPress,
  disabled,
}: {
  label: string;
  onPress: () => void;
  disabled: boolean;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      onPress={onPress}
      disabled={disabled}
      className="rounded-lg border border-border px-3 py-2 disabled:opacity-50"
    >
      <Text className="font-medium text-foreground">{label}</Text>
    </Pressable>
  );
}
