import { useAtomValue } from "@effect/atom-react";
import { squashAtomCommandFailure } from "@ocean/client-runtime/state/runtime";
import {
  ProjectNotebookConflictError,
  type EnvironmentId,
  type NotebookRevisionSummary,
  type ProjectId,
} from "@ocean/contracts";
import * as Schema from "effect/Schema";
import { useGT } from "gt-react";
import { useEffect, useRef, useState } from "react";

import { TextFieldSpeechControls, useTextFieldSpeech } from "~/speech/useTextFieldSpeech";
import { projectEnvironment } from "../../state/projects";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";

export type NotebookSaveOutcome =
  | { status: "saved"; revision: number; content: string }
  | { status: "conflict" }
  | { status: "error" };

export interface NotebookRevisionDetail {
  readonly revision: number;
  readonly content: string;
  readonly updatedAt: string;
}

const AUTOSAVE_DEBOUNCE_MS = 800;
const isNotebookConflict = Schema.is(ProjectNotebookConflictError);

type SaveStatus = "saved" | "saving" | "conflict" | "error";

export function ProjectNotebookPanelView(props: {
  environmentId: EnvironmentId;
  projectId: ProjectId;
  initial: { content: string; revision: number } | null;
  initialLoading: boolean;
  canSave: boolean;
  revisionsOpen: boolean;
  onRevisionsOpenChange: (open: boolean) => void;
  revisions: ReadonlyArray<NotebookRevisionSummary> | null;
  onSave: (content: string, expectedRevision: number) => Promise<NotebookSaveOutcome>;
  onRestoreRevision: (revision: number, expectedRevision: number) => Promise<NotebookSaveOutcome>;
  onFetchRevision: (revision: number) => Promise<NotebookRevisionDetail | null>;
  onReload: () => Promise<{ content: string; revision: number } | null>;
}) {
  const gt = useGT();
  const [draft, setDraft] = useState("");
  const [status, setStatus] = useState<SaveStatus>("saved");
  const [viewed, setViewed] = useState<NotebookRevisionDetail | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const draftRef = useRef("");
  const savedRef = useRef("");
  const revisionRef = useRef(0);
  const seededKeyRef = useRef<string | null>(null);
  const saveTimerRef = useRef<number | undefined>(undefined);
  const latestRef = useRef(props);
  // oxlint-disable-next-line ocean/no-unreasoned-state-sync -- publishes latest callbacks to the debounced autosave timer
  useEffect(() => {
    latestRef.current = props;
  });

  const initial = props.initial;
  // oxlint-disable-next-line ocean/no-unreasoned-state-sync -- seeds the plain textarea once per loaded notebook revision
  useEffect(() => {
    if (initial === null) return;
    const key = `${props.projectId}:${initial.revision}:${initial.content}`;
    if (seededKeyRef.current === key) return;
    seededKeyRef.current = key;
    revisionRef.current = initial.revision;
    savedRef.current = initial.content;
    draftRef.current = initial.content;
    setDraft(initial.content);
    setStatus("saved");
  }, [initial, props.projectId]);

  const runSave = async (text: string): Promise<void> => {
    if (text === savedRef.current) {
      setStatus("saved");
      return;
    }
    setStatus("saving");
    const outcome = await latestRef.current.onSave(text, revisionRef.current);
    if (outcome.status === "saved") {
      revisionRef.current = outcome.revision;
      savedRef.current = outcome.content;
      if (draftRef.current === outcome.content) {
        setStatus("saved");
      } else {
        scheduleSave(draftRef.current);
      }
      return;
    }
    setStatus(outcome.status === "conflict" ? "conflict" : "error");
  };

  const scheduleSave = (text: string) => {
    window.clearTimeout(saveTimerRef.current);
    saveTimerRef.current = window.setTimeout(() => void runSave(text), AUTOSAVE_DEBOUNCE_MS);
  };

  const handleDraftChange = (text: string) => {
    draftRef.current = text;
    setDraft(text);
    if (text === savedRef.current) {
      window.clearTimeout(saveTimerRef.current);
      setStatus("saved");
      return;
    }
    setStatus("saving");
    scheduleSave(text);
  };

  // oxlint-disable-next-line ocean/no-unreasoned-state-sync -- clears the pending autosave when the panel unmounts
  useEffect(() => () => window.clearTimeout(saveTimerRef.current), []);

  const speech = useTextFieldSpeech({
    environmentId: props.environmentId,
    projectId: props.projectId,
    ownerKey: `notebook:${props.environmentId}:${props.projectId}`,
    text: draft,
    textareaRef,
    onTextChange: handleDraftChange,
    disabled: !props.canSave,
  });

  const reload = async () => {
    window.clearTimeout(saveTimerRef.current);
    const fresh = await latestRef.current.onReload();
    if (fresh === null) return;
    seededKeyRef.current = `${props.projectId}:${fresh.revision}:${fresh.content}`;
    revisionRef.current = fresh.revision;
    savedRef.current = fresh.content;
    draftRef.current = fresh.content;
    setDraft(fresh.content);
    setStatus("saved");
    setViewed(null);
  };

  const restore = async (revision: number) => {
    window.clearTimeout(saveTimerRef.current);
    setStatus("saving");
    const outcome = await latestRef.current.onRestoreRevision(revision, revisionRef.current);
    if (outcome.status === "saved") {
      revisionRef.current = outcome.revision;
      savedRef.current = outcome.content;
      draftRef.current = outcome.content;
      setDraft(outcome.content);
      setStatus("saved");
      setViewed(null);
      latestRef.current.onRevisionsOpenChange(false);
      return;
    }
    setStatus(outcome.status === "conflict" ? "conflict" : "error");
  };

  const viewRevision = async (revision: number) => {
    const detail = await latestRef.current.onFetchRevision(revision);
    if (detail !== null) setViewed(detail);
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex flex-wrap items-center gap-2 px-3 py-2">
        <span role="status" aria-live="polite" className="text-xs text-muted-foreground">
          {status === "saved" && !props.initialLoading ? gt("Saved") : null}
          {status === "saving" || props.initialLoading ? gt("Saving…") : null}
          {status === "error" ? gt("Save failed") : null}
        </span>
        {status === "conflict" ? (
          <Button type="button" size="compact" variant="outline" onClick={() => void reload()}>
            {gt("Conflict, reload")}
          </Button>
        ) : null}
        {status === "error" ? (
          <Button
            type="button"
            size="compact"
            variant="outline"
            onClick={() => void runSave(draftRef.current)}
          >
            {gt("Retry save")}
          </Button>
        ) : null}
        <span className="flex-1" />
        <TextFieldSpeechControls speech={speech} disabled={!props.canSave} />
        <Popover open={props.revisionsOpen} onOpenChange={props.onRevisionsOpenChange}>
          <PopoverTrigger
            render={
              <Button type="button" size="compact" variant="outline">
                {gt("Revisions")}
              </Button>
            }
          />
          <PopoverPopup align="end" side="bottom" width="md">
            <div className="flex flex-col gap-2">
              <p className="font-medium text-sm">{gt("Revisions")}</p>
              {props.revisions === null ? (
                <p className="text-muted-foreground text-xs">{gt("Loading revisions…")}</p>
              ) : props.revisions.length === 0 ? (
                <p className="text-muted-foreground text-xs">{gt("No revisions yet")}</p>
              ) : (
                <ul className="flex flex-col gap-1">
                  {props.revisions.map((revision) => (
                    <li key={revision.revision} className="flex items-center gap-2 text-xs">
                      <span className="min-w-0 flex-1 truncate">
                        {gt("Revision {revision}", { revision: revision.revision })}
                        {" · "}
                        {new Date(revision.updatedAt).toLocaleString()}
                      </span>
                      <Button
                        type="button"
                        size="compact"
                        variant="ghost"
                        onClick={() => void viewRevision(revision.revision)}
                      >
                        {gt("View")}
                      </Button>
                      <Button
                        type="button"
                        size="compact"
                        variant="ghost"
                        disabled={!props.canSave}
                        onClick={() => void restore(revision.revision)}
                      >
                        {gt("Restore")}
                      </Button>
                    </li>
                  ))}
                </ul>
              )}
              {viewed === null ? null : (
                <div className="flex flex-col gap-1 border-t border-border/60 pt-2">
                  <p className="text-xs">
                    {gt("Revision {revision}", { revision: viewed.revision })}
                  </p>
                  <pre className="max-h-48 overflow-auto text-xs whitespace-pre-wrap">
                    {viewed.content}
                  </pre>
                </div>
              )}
            </div>
          </PopoverPopup>
        </Popover>
      </div>
      {!props.canSave ? (
        <p className="px-3 pb-1 text-xs text-muted-foreground">
          {gt("Editing is read-only for your role.")}
        </p>
      ) : null}
      <textarea
        ref={textareaRef}
        aria-label={gt("Project notebook")}
        placeholder={gt("Write notes for this project…")}
        value={draft}
        readOnly={!props.canSave || speech.freezesEditor || props.initialLoading}
        onChange={(event) => handleDraftChange(event.currentTarget.value)}
        className="min-h-0 flex-1 resize-none bg-transparent px-3 py-2 text-sm outline-none placeholder:text-muted-foreground"
      />
    </div>
  );
}

export function ProjectNotebookPanel(props: {
  environmentId: EnvironmentId;
  projectId: ProjectId | null;
}) {
  const gt = useGT();
  const [revisionsOpen, setRevisionsOpen] = useState(false);
  const { environmentId, projectId } = props;
  const notebook = useEnvironmentQuery(
    projectId === null
      ? null
      : projectEnvironment.notebookGet({ environmentId, input: { projectId } }),
  );
  const revisions = useEnvironmentQuery(
    revisionsOpen && projectId !== null
      ? projectEnvironment.notebookListRevisions({ environmentId, input: { projectId } })
      : null,
  );
  const canSave = useAtomValue(
    projectEnvironment.notebookSave.permissionAtom(
      environmentId,
      projectId === null ? undefined : { projectId, content: "", expectedRevision: 0 },
    ),
  );
  const saveNotebook = useAtomCommand(projectEnvironment.notebookSave, { reportFailure: false });
  const restoreNotebook = useAtomCommand(projectEnvironment.notebookRestoreRevision, {
    reportFailure: false,
  });
  const fetchNotebook = useAtomCommand(projectEnvironment.notebookGetCommand, {
    reportFailure: false,
  });
  const fetchRevision = useAtomCommand(projectEnvironment.notebookGetRevisionCommand, {
    reportFailure: false,
  });

  if (projectId === null) {
    return (
      <div className="flex flex-1 items-center justify-center px-6">
        <p className="text-center text-muted-foreground text-sm">
          {gt("Open a project thread to use the notebook.")}
        </p>
      </div>
    );
  }

  const toOutcome = (result: Awaited<ReturnType<typeof saveNotebook>>): NotebookSaveOutcome => {
    if (result._tag === "Success") {
      return { status: "saved", revision: result.value.revision, content: result.value.content };
    }
    const failure = squashAtomCommandFailure(result);
    return isNotebookConflict(failure) ||
      (typeof failure === "object" &&
        failure !== null &&
        "_tag" in failure &&
        failure._tag === "ProjectNotebookConflictError")
      ? { status: "conflict" }
      : { status: "error" };
  };

  return (
    <ProjectNotebookPanelView
      environmentId={environmentId}
      projectId={projectId}
      initial={
        notebook.data === undefined || notebook.data === null
          ? notebook.isSuccess
            ? { content: "", revision: 0 }
            : null
          : { content: notebook.data.content, revision: notebook.data.revision }
      }
      initialLoading={notebook.isPending}
      canSave={canSave}
      revisionsOpen={revisionsOpen}
      onRevisionsOpenChange={setRevisionsOpen}
      revisions={revisionsOpen ? (revisions.data?.revisions ?? null) : null}
      onSave={async (content, expectedRevision) =>
        toOutcome(
          await saveNotebook({ environmentId, input: { projectId, content, expectedRevision } }),
        )
      }
      onRestoreRevision={async (revision, expectedRevision) =>
        toOutcome(
          await restoreNotebook({
            environmentId,
            input: { projectId, revision, expectedRevision },
          }),
        )
      }
      onFetchRevision={async (revision) => {
        const result = await fetchRevision({ environmentId, input: { projectId, revision } });
        return result._tag === "Success"
          ? {
              revision: result.value.revision,
              content: result.value.content,
              updatedAt: result.value.updatedAt,
            }
          : null;
      }}
      onReload={async () => {
        const result = await fetchNotebook({ environmentId, input: { projectId } });
        if (result._tag !== "Success") return null;
        return result.value === null
          ? { content: "", revision: 0 }
          : { content: result.value.content, revision: result.value.revision };
      }}
    />
  );
}
