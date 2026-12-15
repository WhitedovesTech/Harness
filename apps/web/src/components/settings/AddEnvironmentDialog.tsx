import { thrownErrorMessage } from "@ocean/client-runtime/errors";
import { m } from "~/i18n/messages";
import { ChevronsLeftRightEllipsisIcon, PlusIcon } from "lucide-react";
import { type ReactNode, useRef, useState } from "react";
import { T, useGT } from "gt-react";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@ocean/client-runtime/state/runtime";

import { Input } from "../ui/input";
import {
  Dialog,
  DialogDescription,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
  DialogTrigger,
} from "../ui/dialog";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { Button } from "../ui/button";
import { AnimatedHeight } from "../AnimatedHeight";
import { connectPairing as connectPairingAtom } from "~/connection/onboarding";
import { type EnvironmentPresentation } from "~/state/environments";
import type { AddEnvironmentPrefill } from "~/state/linkedThreadView";
import { useAtomCommand } from "../../state/use-atom-command";
import { parsePairingUrlFields, parseRemotePairingFields } from "./ConnectionsSettings.logic";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

export function AddEnvironmentDialog({
  open,
  prefill = null,
  routeTarget,
  error,
  initialHost = "",
  onOpenChange,
  onErrorChange,
}: {
  readonly open: boolean;
  /** A machine the user chose elsewhere to pair with; they supply only the pairing code. */
  readonly prefill?: AddEnvironmentPrefill | null;
  readonly routeTarget: EnvironmentPresentation | null;
  /** An address already known for the machine being added, such as one a link uses. */
  readonly initialHost?: string;
  readonly error: string | null;
  readonly savedEnvironments: ReadonlyArray<EnvironmentPresentation>;
  readonly onOpenChange: (open: boolean) => void;
  readonly onErrorChange: (error: string | null) => void;
}) {
  const gt = useGT();
  const connectPairing = useAtomCommand(connectPairingAtom, { reportFailure: false });
  const [savedBackendHost, setSavedBackendHost] = useState(prefill?.host ?? initialHost);
  const [savedBackendPairingCode, setSavedBackendPairingCode] = useState("");
  const [isAddingSavedBackend, setIsAddingSavedBackend] = useState(false);
  const savedBackendSessionRef = useRef(0);
  const handleOpenChange = (nextOpen: boolean) => {
    if (!nextOpen) {
      savedBackendSessionRef.current += 1;
      setSavedBackendHost(initialHost);
      setSavedBackendPairingCode("");
    }
    onOpenChange(nextOpen);
  };
  const handleAddSavedBackend = async () => {
    setIsAddingSavedBackend(true);
    onErrorChange(null);
    let remotePairingInput: ReturnType<typeof parseRemotePairingFields>;
    try {
      remotePairingInput = parseRemotePairingFields({
        host: savedBackendHost,
        pairingCode: savedBackendPairingCode,
      });
    } catch (error) {
      const message =
        error instanceof Error
          ? (thrownErrorMessage(error, m) ?? error.message)
          : gt("Failed to add backend.");
      onErrorChange(message);
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt("Could not add backend"),
          description: message,
        }),
      );
      setIsAddingSavedBackend(false);
      return;
    }

    const expected = routeTarget ?? prefill;
    const result = await connectPairing({
      ...remotePairingInput,
      ...(expected ? { expectedEnvironmentId: expected.environmentId } : {}),
    });
    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        const message =
          error instanceof Error
            ? (thrownErrorMessage(error, m) ?? error.message)
            : gt("Failed to add backend.");
        onErrorChange(message);
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: gt("Could not add backend"),
            description: message,
          }),
        );
      }
      setIsAddingSavedBackend(false);
      return;
    }

    handleOpenChange(false);
    toastManager.add(
      routeTarget
        ? {
            type: "success",
            title: gt("Route added"),
            description: gt("{environment} now has another way to connect.", {
              environment: routeTarget.label,
            }),
          }
        : {
            type: "success",
            title: gt("Backend added"),
            description: gt("The environment is saved and will reconnect on app startup."),
          },
    );
    setIsAddingSavedBackend(false);
  };

  const handleSavedBackendHostChange = (value: string) => {
    const parsedPairingUrl = parsePairingUrlFields(value);
    if (parsedPairingUrl) {
      setSavedBackendHost(parsedPairingUrl.host);
      setSavedBackendPairingCode(parsedPairingUrl.pairingCode);
      return;
    }
    setSavedBackendHost(value);
  };
  const renderConnectionModeCard = (input: {
    readonly title: string;
    readonly description: string;
    readonly icon?: ReactNode;
  }) => (
    <button
      type="button"
      aria-pressed
      className="group flex min-h-24 items-start gap-3 rounded-lg border border-primary/50 bg-primary/5 p-4 text-left"
      disabled={isAddingSavedBackend}
    >
      {input.icon ? (
        <span className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-md border border-primary/30 bg-primary/10 text-primary">
          {input.icon}
        </span>
      ) : null}
      <span className="min-w-0">
        <span className="block text-sm font-medium text-foreground">{input.title}</span>
        <span className="mt-1 block text-xs leading-relaxed text-muted-foreground">
          {input.description}
        </span>
      </span>
    </button>
  );
  const renderRemoteFields = () => (
    <div className="space-y-3">
      <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_10rem]">
        <label className="block">
          <span className="mb-1.5 block text-xs font-medium text-foreground">
            <T>Host</T>
          </span>
          <Input
            value={savedBackendHost}
            onChange={(event) => handleSavedBackendHostChange(event.target.value)}
            placeholder="backend.example.com"
            disabled={isAddingSavedBackend}
            spellCheck={false}
          />
        </label>
        <label className="block">
          <span className="mb-1.5 block text-xs font-medium text-foreground">
            <T>Pairing code</T>
          </span>
          <Input
            value={savedBackendPairingCode}
            onChange={(event) => setSavedBackendPairingCode(event.target.value)}
            placeholder={gt("PAIRCODE")}
            disabled={isAddingSavedBackend}
            spellCheck={false}
          />
        </label>
      </div>
      <div>
        <span className="mt-1 block text-2xs text-muted-foreground">
          <T>Paste a full pairing URL here to fill both fields automatically.</T>
        </span>
      </div>
    </div>
  );
  const renderRemoteModeBody = () => (
    <div className="space-y-4">
      {renderRemoteFields()}
      {error ? <p className="text-xs text-destructive">{error}</p> : null}
      <Button
        variant="outline"
        className="w-full"
        disabled={isAddingSavedBackend}
        onClick={() => void handleAddSavedBackend()}
      >
        <PlusIcon className="size-3.5" />
        {isAddingSavedBackend
          ? gt("Adding…")
          : routeTarget
            ? gt("Add route")
            : gt("Add environment")}
      </Button>
    </div>
  );
  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <SharedTooltipTrigger
        render={
          <DialogTrigger
            render={
              <Button size="xs" variant="ghost-muted" aria-label={gt("Add environment")}>
                <PlusIcon className="size-3" />
                <span>
                  <T>Add environment</T>
                </span>
              </Button>
            }
          />
        }
        label={
          <>
            <T>Add environment</T>
          </>
        }
      />
      <DialogPopup className="max-h-[80dvh] sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>
            {routeTarget
              ? gt("Add a route to {environment}", { environment: routeTarget.label })
              : prefill
                ? gt("Connect to {environment}", { environment: prefill.label })
                : gt("Add Environment")}
          </DialogTitle>
          <DialogDescription>
            {routeTarget
              ? gt(
                  "Pair this machine again over another address, such as its Tailscale name. It joins the existing routes instead of adding a second machine.",
                )
              : prefill
                ? gt(
                    "Create a pairing code on {environment}, in its Settings → Sharing & access or with `ocean auth pairing create`, and enter it here.",
                    { environment: prefill.label },
                  )
                : gt("Pair another environment to this client.")}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div className="space-y-4">
            <div className="grid gap-3 sm:grid-cols-2">
              {renderConnectionModeCard({
                title: gt("Remote link"),
                description: gt("Enter a backend host and pairing code."),
                icon: <ChevronsLeftRightEllipsisIcon aria-hidden className="size-4" />,
              })}
            </div>
            <AnimatedHeight>{renderRemoteModeBody()}</AnimatedHeight>
          </div>
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}
