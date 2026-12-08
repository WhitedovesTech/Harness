import { type FormEvent, useId, useState } from "react";
import { T, useGT } from "gt-react";

import { Button } from "../components/ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../components/ui/dialog";
import { Input } from "../components/ui/input";
import { toastManager } from "../components/ui/toast";
import { useAccountError } from "./AccountGate";
import { accountAction } from "./accountSession";

// Mounted only while open, so each opening starts from empty fields.
export function AccountSecretDialog({
  initialName,
  onClose,
  onSaved,
}: {
  readonly initialName: string;
  readonly onClose: () => void;
  readonly onSaved: () => void;
}) {
  const gt = useGT();
  const describeError = useAccountError();
  const formId = useId();
  const [name, setName] = useState(initialName);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const value = String(new FormData(event.currentTarget).get("value"));
    setBusy(true);
    setError(undefined);
    accountAction({ _tag: "vaultSet", name, value }).then(
      () => onSaved(),
      (cause: unknown) => {
        setError(describeError(cause));
        setBusy(false);
      },
    );
  };

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogPopup className="max-w-md">
        <DialogHeader>
          <DialogTitle>{initialName ? gt("Edit secret") : gt("Add secret")}</DialogTitle>
          <DialogDescription>
            <T>Saving a name that already exists replaces its value.</T>
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <form id={formId} className="grid gap-4" onSubmit={submit}>
            <label className="grid gap-1 text-sm">
              <span>
                <T>Secret name</T>
              </span>
              <Input
                value={name}
                onChange={(event) => setName(event.currentTarget.value)}
                pattern="[A-Za-z][A-Za-z0-9_\x2d]{0,63}"
                required
              />
            </label>
            <label className="grid gap-1 text-sm">
              <span>
                <T>Secret value</T>
              </span>
              <Input name="value" type="password" autoComplete="off" required />
            </label>
            {error && (
              <p role="alert" className="text-sm text-destructive">
                {error}
              </p>
            )}
          </form>
        </DialogPanel>
        <DialogFooter variant="bare">
          <Button variant="outline" onClick={onClose}>
            <T>Cancel</T>
          </Button>
          <Button type="submit" form={formId} disabled={busy}>
            <T>Save secret</T>
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

export function AccountPasswordDialog({ onClose }: { readonly onClose: () => void }) {
  const gt = useGT();
  const describeError = useAccountError();
  const formId = useId();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    setBusy(true);
    setError(undefined);
    accountAction({
      _tag: "changePassword",
      currentPassword: String(fields.get("current")),
      newPassword: String(fields.get("next")),
    }).then(
      () => {
        toastManager.add({ type: "success", title: gt("Password changed.") });
        onClose();
      },
      (cause: unknown) => {
        setError(describeError(cause));
        setBusy(false);
      },
    );
  };

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogPopup className="max-w-md">
        <DialogHeader>
          <DialogTitle>
            <T>Change password</T>
          </DialogTitle>
        </DialogHeader>
        <DialogPanel>
          <form id={formId} className="grid gap-4" onSubmit={submit}>
            <label className="grid gap-1 text-sm">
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
            <label className="grid gap-1 text-sm">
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
            {error && (
              <p role="alert" className="text-sm text-destructive">
                {error}
              </p>
            )}
          </form>
        </DialogPanel>
        <DialogFooter variant="bare">
          <Button variant="outline" onClick={onClose}>
            <T>Cancel</T>
          </Button>
          <Button type="submit" form={formId} disabled={busy}>
            <T>Change password</T>
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
