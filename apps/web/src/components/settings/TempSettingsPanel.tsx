import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@ocean/client-runtime/environment";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@ocean/client-runtime/state/runtime";
import type { EnvironmentId, TempItem, ThreadId } from "@ocean/contracts";
import { Link } from "@tanstack/react-router";
import { T, useGT, Var } from "gt-react";
import { useState } from "react";

import { formatBytes } from "../../lib/formatBytes";
import { useQuietThreadShell } from "../../state/entities";
import { useEnvironmentQuery } from "../../state/query";
import { tempEnvironment } from "../../state/temp";
import { useAtomCommand } from "../../state/use-atom-command";
import { buildThreadRouteParams } from "../../threadRoutes";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../ui/alert-dialog";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Skeleton } from "../ui/skeleton";
import { toastManager } from "../ui/toast";
import { useSettingsScope } from "./SettingsScopeContext";
import { SettingsPageContainer, SettingsRow, SettingsSection } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";

function folderOf(path: string): string {
  const separator = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  return separator > 0 ? path.slice(0, separator) : path;
}

function commonFolder(items: ReadonlyArray<TempItem>): string | null {
  const first = items[0];
  if (!first) return null;
  const folder = folderOf(first.path);
  return items.every((item) => folderOf(item.path) === folder) ? folder : null;
}

function createdDateLabel(createdAt: string): string {
  const date = new Date(createdAt);
  return Number.isNaN(date.getTime())
    ? createdAt
    : new Intl.DateTimeFormat(undefined, { dateStyle: "medium" }).format(date);
}

function TempThreadLink({
  environmentId,
  threadId,
}: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
}) {
  const gt = useGT();
  const ref = scopeThreadRef(environmentId, threadId);
  const title = useQuietThreadShell(ref)?.title.trim();
  if (!title) {
    return (
      <Link
        to="/$environmentId/$threadId"
        params={buildThreadRouteParams(ref)}
        className="underline underline-offset-2 hover:text-foreground"
      >
        {gt("Open session")}
      </Link>
    );
  }
  return (
    <Link
      to="/$environmentId/$threadId"
      params={buildThreadRouteParams(ref)}
      className="underline underline-offset-2 hover:text-foreground"
    >
      {title}
    </Link>
  );
}

function TempEnvironmentItems({
  environmentId,
  environmentLabel,
  showLabel,
}: {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly showLabel: boolean;
}) {
  const gt = useGT();
  const query = useEnvironmentQuery(tempEnvironment.list({ environmentId, input: {} }));
  const canKeep = useAtomValue(tempEnvironment.keep.permissionAtom(environmentId));
  const canRemove = useAtomValue(tempEnvironment.remove.permissionAtom(environmentId));
  const keep = useAtomCommand(tempEnvironment.keep);
  const remove = useAtomCommand(tempEnvironment.remove);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [pendingRemove, setPendingRemove] = useState<TempItem | null>(null);

  const reportFailure = (result: Awaited<ReturnType<typeof keep>>) => {
    if (result._tag === "Success" || isAtomCommandInterrupted(result)) return;
    const error = squashAtomCommandFailure(result);
    toastManager.add({
      type: "error",
      title: gt("Could not update temp item"),
      description: error instanceof Error ? error.message : gt("An error occurred."),
    });
  };

  const runKeep = async (item: TempItem) => {
    if (busyId !== null) return;
    setBusyId(item.id);
    const result = await keep({ environmentId, input: { id: item.id } });
    setBusyId(null);
    reportFailure(result);
  };

  const runRemove = async () => {
    const item = pendingRemove;
    if (item === null || busyId !== null) return;
    setPendingRemove(null);
    setBusyId(item.id);
    const result = await remove({ environmentId, input: { id: item.id } });
    setBusyId(null);
    reportFailure(result);
  };

  if (query.data === null && query.isPending) {
    return (
      <div className="grid gap-3 px-4 py-3">
        <Skeleton className="h-4 w-40" />
        <Skeleton className="h-8 w-full" />
      </div>
    );
  }
  if (query.data === null && query.error !== null) {
    return (
      <SettingsRow
        title={gt("Could not load temp items")}
        description={query.error}
        control={
          <Button size="sm" variant="outline" onClick={query.refresh}>
            <T>Retry</T>
          </Button>
        }
      />
    );
  }

  const items = query.data?.items ?? [];
  const folder = commonFolder(items);
  if (items.length === 0) {
    return (
      <SettingsRow
        title={
          showLabel
            ? gt("Temp on {environment}", { environment: environmentLabel })
            : gt("No temp items")
        }
        description={gt(
          "Agents put temporary downloads here and ask whether to keep them. Nothing is removed automatically.",
        )}
      />
    );
  }

  return (
    <>
      {folder !== null ? (
        <SettingsRow
          title={
            showLabel
              ? gt("Folder on {environment}", { environment: environmentLabel })
              : gt("Folder")
          }
          description={<code className="wrap-anywhere select-text">{folder}</code>}
        />
      ) : null}
      {items.map((item) => (
        <SettingsRow
          key={item.id}
          title={
            <span className="inline-flex max-w-full flex-wrap items-center gap-2">
              <span className="wrap-anywhere">{item.name}</span>
              {item.status === "kept" ? (
                <Badge variant="success" size="sm">
                  <T>Kept</T>
                </Badge>
              ) : (
                <Badge variant="warning" size="sm">
                  <T>Unreviewed</T>
                </Badge>
              )}
            </span>
          }
          description={
            <span className="block space-y-1">
              <span className="block wrap-anywhere">
                {item.source} · {formatBytes(item.sizeBytes)} · {createdDateLabel(item.createdAt)}
              </span>
              <span className="block">
                <T>Session</T>:{" "}
                {item.threadId === null ? (
                  gt("None")
                ) : (
                  <TempThreadLink environmentId={environmentId} threadId={item.threadId} />
                )}
              </span>
              <span className="block wrap-anywhere">
                <T>Path</T>: <code className="select-text">{item.path}</code>
              </span>
            </span>
          }
          control={
            <div className="flex flex-wrap items-center gap-2">
              {item.status === "unreviewed" ? (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busyId !== null || canKeep !== true}
                  onClick={() => void runKeep(item)}
                >
                  <T>Keep</T>
                </Button>
              ) : null}
              <Button
                size="sm"
                variant="destructive-outline"
                disabled={busyId !== null || canRemove !== true}
                onClick={() => setPendingRemove(item)}
              >
                <T>Remove</T>
              </Button>
            </div>
          }
        />
      ))}
      <AlertDialog
        open={pendingRemove !== null}
        onOpenChange={(open) => {
          if (!open) setPendingRemove(null);
        }}
      >
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {pendingRemove === null ? null : (
                <T>
                  Remove <Var>{pendingRemove.name}</Var>?
                </T>
              )}
            </AlertDialogTitle>
            <AlertDialogDescription>
              <T>This deletes its files from the temp folder. This cannot be undone.</T>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose render={<Button variant="outline" />}>
              <T>Cancel</T>
            </AlertDialogClose>
            <Button variant="destructive" onClick={() => void runRemove()}>
              <T>Remove</T>
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </>
  );
}

export function TempSettingsPanel() {
  const gt = useGT();
  const searchableSetting = useSearchableSetting();
  const { connectedEnvironments } = useSettingsScope();
  return (
    <SettingsPageContainer>
      <SettingsSection id={searchableSetting("temp-folder").id} title={gt("Temp")}>
        {connectedEnvironments.length === 0 ? (
          <SettingsRow
            title={gt("No environment connected")}
            description={gt(
              "Agents put temporary downloads here and ask whether to keep them. Nothing is removed automatically.",
            )}
          />
        ) : (
          connectedEnvironments.map((environment) => (
            <TempEnvironmentItems
              key={environment.environmentId}
              environmentId={environment.environmentId}
              environmentLabel={environment.label}
              showLabel={connectedEnvironments.length > 1}
            />
          ))
        )}
      </SettingsSection>
    </SettingsPageContainer>
  );
}
