import type { BeastModeApproval } from "@ocean/contracts";
import { T, useGT, useMessages, Var } from "gt-react";

import {
  AlertDialog,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../ui/alert-dialog";
import { Button } from "../ui/button";
import { DialogAction } from "../ui/dialog";
import { intentLabel } from "./beastMode.logic";

/**
 * Cannot be dismissed without an answer: the agent is waiting on a delete, payment, send, system
 * change or administrator launch, and Deny is the focused choice.
 */
export function BeastModeApprovalDialog({
  approval,
  environmentLabel,
  threadTitle,
  moreWaiting,
  busy,
  onAnswer,
}: {
  readonly approval: BeastModeApproval;
  readonly environmentLabel: string | null;
  /** Null when the action does not belong to a thread. */
  readonly threadTitle: string | null;
  readonly moreWaiting: number;
  readonly busy: boolean;
  readonly onAnswer: (decision: "approve" | "deny") => void;
}) {
  const gt = useGT();
  const m = useMessages();
  return (
    <AlertDialog open>
      <AlertDialogPopup data-testid="beast-mode-approval">
        <AlertDialogHeader>
          <AlertDialogTitle>
            <T>Allow an agent to do this?</T>
          </AlertDialogTitle>
          <AlertDialogDescription>
            <T>
              Beast Mode waits for your answer. If you do not answer in 5 minutes, it is declined.
            </T>
          </AlertDialogDescription>
          <dl className="mt-1 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-sm">
            <dt className="text-muted-foreground">
              <T>Thread</T>
            </dt>
            <dd className="wrap-anywhere">{threadTitle ?? gt("No thread")}</dd>
            {environmentLabel === null ? null : (
              <>
                <dt className="text-muted-foreground">
                  <T>Computer</T>
                </dt>
                <dd className="wrap-anywhere">{environmentLabel}</dd>
              </>
            )}
            <dt className="text-muted-foreground">
              <T>Kind</T>
            </dt>
            <dd>{intentLabel(approval.intent, m)}</dd>
            <dt className="text-muted-foreground">
              <T>Action</T>
            </dt>
            <dd className="wrap-anywhere font-medium">{approval.summary}</dd>
          </dl>
          {moreWaiting > 0 ? (
            <p className="text-sm text-muted-foreground">
              <T>
                <Var>{moreWaiting}</Var> more waiting
              </T>
            </p>
          ) : null}
        </AlertDialogHeader>
        <AlertDialogFooter>
          <DialogAction variant="outline" disabled={busy} onClick={() => onAnswer("deny")}>
            <T>Deny</T>
          </DialogAction>
          <Button disabled={busy} onClick={() => onAnswer("approve")}>
            <T>Allow</T>
          </Button>
        </AlertDialogFooter>
      </AlertDialogPopup>
    </AlertDialog>
  );
}
