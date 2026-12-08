import { useAtomValue } from "@effect/atom-react";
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
import { T, useGT, Var } from "gt-react";
import { LockKeyholeIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { useStableCallback } from "~/hooks/useStableCallback";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { serverEnvironment } from "~/state/server";
import { useAtomCommand } from "~/state/use-atom-command";
import { ensureLocalApi } from "../../localApi";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Spinner } from "../ui/spinner";
import { vaultDialogTargetAtom } from "./vaultDialogState";

export function VaultDialogHost() {
  const target = useAtomValue(vaultDialogTargetAtom);
  if (target === null) return null;
  return (
    <VaultDialog
      key={`${target.environmentId}:${target.projectId}`}
      environmentId={target.environmentId}
      projectId={target.projectId}
      projectTitle={target.projectTitle}
      onClose={() => appAtomRegistry.set(vaultDialogTargetAtom, null)}
    />
  );
}

type Editing =
  | { readonly kind: "add" }
  | { readonly kind: "replace"; readonly name: string }
  | { readonly kind: "rename"; readonly name: string };

type Loaded =
  | { readonly status: "loading" }
  | { readonly status: "failed" }
  | { readonly status: "ready"; readonly entries: ReadonlyArray<VaultEntry> };

function VaultDialog(props: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly projectTitle: string;
  readonly onClose: () => void;
}) {
  const { environmentId, projectId } = props;
  const gt = useGT();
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
  // Enter and click can both submit before a render.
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

  // oxlint-disable-next-line ocean/no-unreasoned-state-sync -- loads the names from the server when the dialog opens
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

  const remove = async (entry: VaultEntry) => {
    if (busy) return;
    const confirmed = await ensureLocalApi().dialogs.confirm(
      gt(
        'Delete "{name}" from the project .env?\nAgents lose access to it. This cannot be undone.',
        {
          name: entry.name,
        },
      ),
      { variant: "destructive" },
    );
    if (!confirmed || closed.current) return;
    setBusy(true);
    setError(null);
    const result = await deleteVaultSecret({
      environmentId,
      input: { projectId, name: entry.name },
    });
    if (closed.current) return;
    setBusy(false);
    if (result._tag !== "Success" && !isAtomCommandInterrupted(result)) {
      setError(failureMessage(result));
      return;
    }
    await reload();
  };

  const entries = loaded.status === "ready" ? loaded.entries : [];

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) props.onClose();
      }}
    >
      <DialogPopup className="max-w-lg">
        <DialogHeader>
          <DialogTitle>
            <T>.env</T>
          </DialogTitle>
          <DialogDescription>
            <T>
              Secrets for <Var>{props.projectTitle}</Var>. Agents use one by its name, and values
              are never shown again after you save them.
            </T>
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div className="flex flex-col gap-3">
            {loaded.status === "loading" ? (
              <div className="flex items-center gap-2 text-muted-foreground text-sm">
                <Spinner className="size-3.5" />
                <T>Loading...</T>
              </div>
            ) : null}
            {loaded.status === "failed" ? (
              <p role="alert" className="text-destructive text-xs">
                <T>Could not load the project .env.</T>
              </p>
            ) : null}
            {loaded.status === "ready" && entries.length === 0 && editing === null ? (
              <p className="flex items-center gap-2 text-muted-foreground text-sm">
                <LockKeyholeIcon aria-hidden className="size-4 shrink-0" />
                <T>Agents can use these by name; they never see the value in chat.</T>
              </p>
            ) : null}
            {entries.length > 0 ? (
              <ul className="flex flex-col divide-y divide-border rounded-md border">
                {entries.map((entry) => (
                  <li key={entry.name} className="flex items-center gap-2 px-3 py-2">
                    <div className="flex min-w-0 flex-1 flex-col">
                      <span className="truncate font-mono text-sm">{entry.name}</span>
                      <span className="text-muted-foreground text-xs">
                        {gt("Updated {date}", {
                          date: new Date(entry.updatedAt).toLocaleString(),
                        })}
                      </span>
                    </div>
                    {canChange ? (
                      <>
                        <Button
                          size="xs"
                          variant="ghost-muted"
                          disabled={busy}
                          onClick={() => {
                            setEditing({ kind: "replace", name: entry.name });
                            setName("");
                            setValue("");
                            setError(null);
                          }}
                        >
                          <T context="button that replaces a saved secret's value">Replace</T>
                        </Button>
                        <Button
                          size="xs"
                          variant="ghost-muted"
                          disabled={busy}
                          onClick={() => {
                            setEditing({ kind: "rename", name: entry.name });
                            setName(entry.name);
                            setValue("");
                            setError(null);
                          }}
                        >
                          <T context="button that renames a saved secret">Rename</T>
                        </Button>
                        <Button
                          size="xs"
                          variant="ghost-muted"
                          disabled={busy}
                          onClick={() => void remove(entry)}
                        >
                          <T context="button that deletes a saved secret">Delete</T>
                        </Button>
                      </>
                    ) : null}
                  </li>
                ))}
              </ul>
            ) : null}
            {editing !== null ? (
              <form
                className="flex flex-col gap-2 rounded-md border p-3"
                onSubmit={(event) => {
                  event.preventDefault();
                  void submit();
                }}
              >
                {editing.kind === "replace" ? (
                  <p className="font-mono text-sm">{editing.name}</p>
                ) : (
                  <Input
                    autoFocus
                    autoComplete="off"
                    spellCheck={false}
                    aria-label={gt("Secret name")}
                    placeholder={gt("Name, like kaggle")}
                    value={name}
                    maxLength={64}
                    onChange={(event) => setName(event.target.value)}
                  />
                )}
                {editing.kind !== "rename" ? (
                  <Input
                    autoFocus={editing.kind === "replace"}
                    type="password"
                    autoComplete="new-password"
                    spellCheck={false}
                    aria-label={gt("Secret value")}
                    placeholder={gt("Value")}
                    value={value}
                    onChange={(event) => setValue(event.target.value)}
                  />
                ) : null}
                {editing.kind !== "replace" && name.length > 0 && !nameValid ? (
                  <p className="text-muted-foreground text-xs">
                    <T>Start with a letter. Use letters, digits, - and _, up to 64 characters.</T>
                  </p>
                ) : null}
                <div className="flex justify-end gap-2">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={stopEditing}
                    disabled={busy}
                  >
                    <T>Cancel</T>
                  </Button>
                  <Button type="submit" size="sm" disabled={!canSubmit}>
                    {editing.kind === "add"
                      ? gt("Save secret")
                      : editing.kind === "replace"
                        ? gt("Replace value")
                        : gt("Rename")}
                  </Button>
                </div>
              </form>
            ) : null}
            {error !== null ? (
              <p role="alert" className="text-destructive text-xs">
                {error}
              </p>
            ) : null}
          </div>
        </DialogPanel>
        <DialogFooter>
          {canChange && editing === null ? (
            <Button
              size="sm"
              variant="outline"
              disabled={busy || loaded.status !== "ready"}
              onClick={() => {
                setEditing({ kind: "add" });
                setName("");
                setValue("");
                setError(null);
              }}
            >
              <T>Add secret</T>
            </Button>
          ) : null}
          <Button size="sm" onClick={props.onClose} disabled={busy}>
            <T context="button that closes the dialog">Done</T>
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
