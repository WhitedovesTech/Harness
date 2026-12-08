import { useState } from "react";
import { Link } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import { UserRoundIcon } from "lucide-react";
import { Button } from "../components/ui/button";
import { Popover, PopoverPopup, PopoverTrigger } from "../components/ui/popover";
import { useAccountError } from "./AccountGate";
import { signOut, useAccountProfile, useAccountStatus } from "./accountSession";

export function AccountPopover() {
  const gt = useGT();
  const profile = useAccountProfile();
  const canManage = useAccountStatus()?.canManage;
  const describeError = useAccountError();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  if (!profile) return null;
  return (
    <Popover>
      <PopoverTrigger render={<Button variant="ghost" size="icon-sm" aria-label={gt("Account")} />}>
        <UserRoundIcon />
      </PopoverTrigger>
      <PopoverPopup side="top" align="start" width="sm">
        <div className="space-y-2">
          <p className="truncate text-sm font-medium">{profile.email}</p>
          <div className="flex gap-2">
            <Button variant="ghost" size="sm" render={<Link to="/settings/account" />}>
              <T>Account settings</T>
            </Button>
            {canManage && (
              <Button
                variant="ghost"
                size="sm"
                disabled={busy}
                onClick={() => {
                  setBusy(true);
                  setError(undefined);
                  void signOut()
                    .catch((cause) => setError(describeError(cause)))
                    .finally(() => setBusy(false));
                }}
              >
                <T>Log out</T>
              </Button>
            )}
          </div>
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
        </div>
      </PopoverPopup>
    </Popover>
  );
}
