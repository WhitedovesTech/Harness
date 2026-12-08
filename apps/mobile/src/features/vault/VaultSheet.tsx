import { useAtomValue } from "@effect/atom-react";
import { useNavigation, type StaticScreenProps } from "@react-navigation/native";
import { scopeProjectRef } from "@ocean/client-runtime/environment";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@ocean/client-runtime/state/runtime";
import {
  type EnvironmentId,
  type ProjectId,
  VAULT_NAME_PATTERN,
  type VaultEntry,
} from "@ocean/contracts";
import { msg, T, useGT, useMessages, Var } from "gt-react-native";
import { useEffect, useMemo, useRef, useState } from "react";
import { Keyboard, Platform, ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppBar } from "../../components/ui/AppBar";
import { type AppSymbolName, SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text, AppTextInput } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { ScreenContent } from "../../components/ui/ScreenContent";
import { SecretTextInput } from "../../components/ui/SecretTextInput";
import { SheetHeader } from "../../components/ui/SheetHeader";
import { cn } from "../../lib/cn";
import { useStableCallback } from "../../lib/useStableCallback";
import { NativeStackScreenOptions } from "../../native/StackHeader";
import { useProject } from "../../state/entities";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";

const TITLE = msg(".env");
const LOCK_SYMBOL: AppSymbolName = { ios: "lock", android: "lock" };

type VaultSheetTarget = { readonly environmentId: EnvironmentId; readonly projectId: ProjectId };

type Editing =
  | { readonly kind: "add" }
  | { readonly kind: "replace"; readonly name: string }
  | { readonly kind: "rename"; readonly name: string };

type Loaded =
  | { readonly status: "loading" }
  | { readonly status: "failed" }
  | { readonly status: "ready"; readonly entries: ReadonlyArray<VaultEntry> };

/** Names and dates only: the server never sends a value back, so none is ever rendered here. */
export function VaultSheet({ route }: StaticScreenProps<VaultSheetTarget>) {
  const gt = useGT();
  const m = useMessages();
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const { environmentId, projectId } = route.params;
  const projectRef = useMemo(
    () => scopeProjectRef(environmentId, projectId),
    [environmentId, projectId],
  );
  const project = useProject(projectRef);
  const canChange = useAtomValue(serverEnvironment.setVaultSecret.permissionAtom(environmentId));
  // The failure cause can hold the submitted value; keep it out of the console.
  const commandOptions = { reportFailure: false, reportDefect: false } as const;
  const listVault = useAtomCommand(serverEnvironment.listVault, {
    label: "list vault",
    ...commandOptions,
  });
  const setVaultSecret = useAtomCommand(serverEnvironment.setVaultSecret, {
    label: "set vault secret",
    ...commandOptions,
  });
  const renameVaultSecret = useAtomCommand(serverEnvironment.renameVaultSecret, {
    label: "rename vault secret",
    ...commandOptions,
  });
  const deleteVaultSecret = useAtomCommand(serverEnvironment.deleteVaultSecret, {
    label: "delete vault secret",
    ...commandOptions,
  });

  const [loaded, setLoaded] = useState<Loaded>({ status: "loading" });
  const [editing, setEditing] = useState<Editing | null>(null);
  const [name, setName] = useState("");
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Return and a tap can both submit before a render.
  const inFlight = useRef(false);
  const closed = useRef(false);

  const reload = useStableCallback(async () => {
    const result = await listVault({ environmentId, input: { projectId } });
    if (closed.current || isAtomCommandInterrupted(result)) return;
    setLoaded(
      result._tag === "Success"
        ? { status: "ready", entries: result.value.entries }
        : { status: "failed" },
    );
  });

  // oxlint-disable-next-line ocean/no-unreasoned-state-sync -- loads the names from the server when the sheet opens
  useEffect(() => {
    closed.current = false;
    void reload();
    return () => {
      closed.current = true;
    };
  }, [reload]);

  const failureMessage = (result: Parameters<typeof squashAtomCommandFailure>[0]) => {
    const failure = squashAtomCommandFailure(result);
    return failure instanceof Error && failure.message.length > 0
      ? failure.message
      : gt("Could not reach the project .env.");
  };

  const startEditing = (next: Editing, initialName: string) => {
    setEditing(next);
    setName(initialName);
    setValue("");
    setError(null);
  };

  const stopEditing = () => {
    setEditing(null);
    setName("");
    setValue("");
    setError(null);
  };

  const nameValid = VAULT_NAME_PATTERN.test(name);
  const canSubmit =
    editing !== null &&
    !busy &&
    (editing.kind === "add"
      ? nameValid && value.length > 0
      : editing.kind === "replace"
        ? value.length > 0
        : nameValid && name !== editing.name);

  const submit = async () => {
    if (editing === null || !canSubmit || inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setError(null);
    const result =
      editing.kind === "rename"
        ? await renameVaultSecret({
            environmentId,
            input: { projectId, name: editing.name, newName: name },
          })
        : await setVaultSecret({
            environmentId,
            input: {
              projectId,
              name: editing.kind === "add" ? name : editing.name,
              value,
            },
          });
    inFlight.current = false;
    if (closed.current) return;
    setBusy(false);
    if (result._tag === "Success") {
      stopEditing();
      await reload();
      return;
    }
    if (!isAtomCommandInterrupted(result)) setError(failureMessage(result));
  };

  const deleteEntry = async (entry: VaultEntry) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setError(null);
    const result = await deleteVaultSecret({
      environmentId,
      input: { projectId, name: entry.name },
    });
    inFlight.current = false;
    if (closed.current) return;
    setBusy(false);
    if (result._tag !== "Success" && !isAtomCommandInterrupted(result)) {
      setError(failureMessage(result));
      return;
    }
    await reload();
  };

  const confirmDelete = (entry: VaultEntry) => {
    if (busy) return;
    Dialog.confirm({
      title: gt('Delete "{name}" from the project .env?', { name: entry.name }),
      message: gt("Agents lose access to it. This cannot be undone."),
      confirmText: gt("Delete"),
      destructive: true,
      onConfirm: () => void deleteEntry(entry),
    });
  };

  // Return only dismisses; Save is the explicit action.
  const dismissKeyboard = () => Keyboard.dismiss();
  const close = () => navigation.goBack();
  const entries = loaded.status === "ready" ? loaded.entries : [];

  const content = (
    <ScrollView
      nestedScrollEnabled
      keyboardShouldPersistTaps="handled"
      className="flex-1"
      contentInsetAdjustmentBehavior={Platform.OS === "ios" ? "automatic" : "never"}
      contentContainerClassName="gap-5 px-5 pt-4"
      contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 16) + 8 }}
    >
      {project !== null ? (
        <Text className="text-sm leading-normal text-foreground-secondary">
          <T>
            Secrets for <Var>{project.title}</Var>. Agents use one by its name, and values are never
            shown again after you save them.
          </T>
        </Text>
      ) : null}
      {loaded.status === "loading" ? (
        <Text className="text-sm text-foreground-muted">{gt("Loading...")}</Text>
      ) : null}
      {loaded.status === "failed" ? (
        <Text accessibilityRole="alert" className="text-sm text-danger-foreground">
          <T>Could not load the project .env.</T>
        </Text>
      ) : null}
      {loaded.status === "ready" && entries.length === 0 && editing === null ? (
        <View className="flex-row gap-3">
          <View className="size-10 items-center justify-center rounded-full border border-border bg-card">
            <SymbolView name={LOCK_SYMBOL} size={18} tintColorClassName="accent-foreground" />
          </View>
          <Text className="min-w-0 flex-1 text-sm leading-normal text-foreground-secondary">
            <T>Agents can use these by name; they never see the value in chat.</T>
          </Text>
        </View>
      ) : null}
      {entries.length > 0 ? (
        <View className="overflow-hidden rounded-2xl border border-border bg-card">
          {entries.map((entry, index) => (
            <VaultEntryRow
              key={entry.name}
              entry={entry}
              showDivider={index > 0}
              canChange={canChange}
              disabled={busy}
              onReplace={() => startEditing({ kind: "replace", name: entry.name }, "")}
              onRename={() => startEditing({ kind: "rename", name: entry.name }, entry.name)}
              onDelete={() => confirmDelete(entry)}
            />
          ))}
        </View>
      ) : null}
      {editing !== null ? (
        <View className="gap-3 rounded-2xl border border-border bg-card p-3.5">
          {editing.kind === "replace" ? (
            <Text selectable className="font-mono text-sm text-foreground">
              {editing.name}
            </Text>
          ) : (
            <AppTextInput
              accessibilityLabel={gt("Secret name")}
              placeholder={gt("Name, like kaggle")}
              value={name}
              onChangeText={setName}
              maxLength={64}
              autoCapitalize="none"
              autoComplete="off"
              autoCorrect={false}
              spellCheck={false}
              returnKeyType="done"
              onSubmitEditing={dismissKeyboard}
              className="min-h-13.5 rounded-2xl border border-input-border bg-input px-3.5 font-mono text-sm text-foreground"
            />
          )}
          {editing.kind !== "rename" ? (
            <SecretTextInput
              accessibilityLabel={gt("Secret value")}
              placeholder={gt("Value")}
              value={value}
              onChangeText={setValue}
              onSubmitEditing={dismissKeyboard}
              editable={!busy}
            />
          ) : null}
          {editing.kind !== "replace" && name.length > 0 && !nameValid ? (
            <Text className="text-xs text-foreground-muted">
              <T>Start with a letter. Use letters, digits, - and _, up to 64 characters.</T>
            </Text>
          ) : null}
          <View className="flex-row justify-end gap-2">
            <Button
              label={gt("Cancel")}
              size="compact"
              tone="text"
              disabled={busy}
              onPress={stopEditing}
            />
            <Button
              label={
                editing.kind === "add"
                  ? gt("Save secret")
                  : editing.kind === "replace"
                    ? gt("Replace value")
                    : gt("Rename")
              }
              size="compact"
              tone="primary"
              loading={busy}
              disabled={!canSubmit}
              onPress={() => void submit()}
            />
          </View>
        </View>
      ) : null}
      {error !== null ? (
        <Text accessibilityRole="alert" className="text-sm text-danger-foreground">
          {error}
        </Text>
      ) : null}
      {canChange && editing === null && loaded.status === "ready" ? (
        <Button
          label={gt("Add secret")}
          tone="primary"
          fullWidth
          disabled={busy}
          onPress={() => startEditing({ kind: "add" }, "")}
        />
      ) : null}
    </ScrollView>
  );

  if (Platform.OS === "ios") {
    return (
      <View collapsable={false} className="flex-1 bg-sheet">
        <SheetHeader
          presentation="native"
          title={m(TITLE)}
          onClose={close}
          dismissDisabled={busy}
        />
        {content}
      </View>
    );
  }

  return (
    <View collapsable={false} className="flex-1 bg-header">
      <NativeStackScreenOptions options={{ sheetCornerRadius: 28 }} />
      <AppBar sheet title={m(TITLE)} hideBottomBorder onBack={close} />
      <ScreenContent>{content}</ScreenContent>
    </View>
  );
}

function VaultEntryRow(props: {
  readonly entry: VaultEntry;
  readonly showDivider: boolean;
  readonly canChange: boolean;
  readonly disabled: boolean;
  readonly onReplace: () => void;
  readonly onRename: () => void;
  readonly onDelete: () => void;
}) {
  const gt = useGT();
  return (
    <View className={cn("gap-2.5 px-3.5 py-3", props.showDivider && "border-t border-border")}>
      <View className="min-w-0 gap-0.5">
        <Text numberOfLines={1} className="font-mono text-sm text-foreground">
          {props.entry.name}
        </Text>
        <Text className="text-xs text-foreground-muted">
          {gt("Updated {date}", { date: new Date(props.entry.updatedAt).toLocaleString() })}
        </Text>
      </View>
      {props.canChange ? (
        <View className="flex-row flex-wrap gap-2">
          <Button
            label={gt("Replace", { $context: "button that replaces a saved secret's value" })}
            size="compact"
            tone="text"
            disabled={props.disabled}
            onPress={props.onReplace}
          />
          <Button
            label={gt("Rename", { $context: "button that renames a saved secret" })}
            size="compact"
            tone="text"
            disabled={props.disabled}
            onPress={props.onRename}
          />
          <Button
            label={gt("Delete", { $context: "button that deletes a saved secret" })}
            size="compact"
            tone="danger"
            disabled={props.disabled}
            onPress={props.onDelete}
          />
        </View>
      ) : null}
    </View>
  );
}
