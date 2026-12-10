import {
  ProjectId,
  PROJECT_NOTEBOOK_MAX_BYTES,
  ProjectNotebookTooLargeError,
  ProjectNotebookConflictError,
  ProjectNotebookMatchNotFoundError,
  ProjectNotebookOperationError,
  ProjectNotebookRevisionNotFoundError,
  type NotebookRevision,
  type NotebookRevisionSummary,
  type ProjectNotebook,
} from "@ocean/contracts";
import * as KeyedLock from "@ocean/shared/KeyedLock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as SqlClient from "effect/sql/SqlClient";

const PROJECT_NOTEBOOK_REVISION_LIMIT = 50;

interface NotebookRow {
  readonly project_id: string;
  readonly revision: number;
  readonly content: string;
  readonly size: number;
  readonly updated_at: string;
}

type NotebookOperation = ProjectNotebookOperationError["operation"];
type NotebookError =
  | ProjectNotebookTooLargeError
  | ProjectNotebookConflictError
  | ProjectNotebookRevisionNotFoundError
  | ProjectNotebookMatchNotFoundError
  | ProjectNotebookOperationError;

export class ProjectNotebookService extends Context.Service<
  ProjectNotebookService,
  {
    readonly get: (
      projectId: ProjectId,
    ) => Effect.Effect<Option.Option<ProjectNotebook>, ProjectNotebookOperationError>;
    readonly save: (input: {
      readonly projectId: ProjectId;
      readonly content: string;
      readonly expectedRevision: number;
    }) => Effect.Effect<ProjectNotebook, NotebookError>;
    readonly listRevisions: (
      projectId: ProjectId,
    ) => Effect.Effect<ReadonlyArray<NotebookRevisionSummary>, ProjectNotebookOperationError>;
    readonly getRevision: (input: {
      readonly projectId: ProjectId;
      readonly revision: number;
    }) => Effect.Effect<NotebookRevision, NotebookError>;
    readonly restoreRevision: (input: {
      readonly projectId: ProjectId;
      readonly revision: number;
      readonly expectedRevision?: number | undefined;
    }) => Effect.Effect<ProjectNotebook, NotebookError>;
    readonly append: (input: {
      readonly projectId: ProjectId;
      readonly content: string;
    }) => Effect.Effect<ProjectNotebook, NotebookError>;
    readonly replace: (input: {
      readonly projectId: ProjectId;
      readonly find: string;
      readonly replacement: string;
    }) => Effect.Effect<ProjectNotebook, NotebookError>;
  }
>()("ocean/project/ProjectNotebookService") {}

const byteSize = (content: string) => new TextEncoder().encode(content).length;

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const locks = yield* KeyedLock.make<ProjectId>();

  const operationError =
    (operation: NotebookOperation, projectId?: ProjectId) => (cause: unknown) =>
      new ProjectNotebookOperationError({
        operation,
        ...(projectId === undefined ? {} : { projectId }),
        cause,
      });

  const currentRow = Effect.fn("ProjectNotebookService.currentRow")(function* (
    projectId: ProjectId,
  ) {
    const rows = yield* sql<NotebookRow>`
      SELECT project_id, revision, content, size, updated_at
      FROM project_notebook_revisions
      WHERE project_id = ${projectId}
      ORDER BY revision DESC
      LIMIT 1
    `.pipe(Effect.mapError(operationError("get", projectId)));
    return Option.fromUndefinedOr(rows[0]);
  });

  const rowForRevision = Effect.fn("ProjectNotebookService.rowForRevision")(function* (input: {
    readonly projectId: ProjectId;
    readonly revision: number;
  }) {
    const rows = yield* sql<NotebookRow>`
      SELECT project_id, revision, content, size, updated_at
      FROM project_notebook_revisions
      WHERE project_id = ${input.projectId} AND revision = ${input.revision}
    `.pipe(Effect.mapError(operationError("get-revision", input.projectId)));
    return Option.fromUndefinedOr(rows[0]);
  });

  const toNotebook = (row: NotebookRow): ProjectNotebook => ({
    projectId: ProjectId.make(row.project_id),
    content: row.content,
    updatedAt: row.updated_at,
    revision: row.revision,
  });

  const toRevision = (row: NotebookRow): NotebookRevision => ({
    projectId: ProjectId.make(row.project_id),
    revision: row.revision,
    content: row.content,
    updatedAt: row.updated_at,
    size: row.size,
  });

  const saveLocked = Effect.fn("ProjectNotebookService.saveLocked")(function* (input: {
    readonly projectId: ProjectId;
    readonly content: string;
    readonly expectedRevision: number;
  }) {
    if (byteSize(input.content) > PROJECT_NOTEBOOK_MAX_BYTES) {
      return yield* new ProjectNotebookTooLargeError({ projectId: input.projectId });
    }
    const saved = yield* sql
      .withTransaction(
        Effect.gen(function* () {
          const current = yield* currentRow(input.projectId);
          const actualRevision = current._tag === "Some" ? current.value.revision : 0;
          if (actualRevision !== input.expectedRevision) {
            return yield* new ProjectNotebookConflictError({
              projectId: input.projectId,
              expectedRevision: input.expectedRevision,
              actualRevision,
            });
          }
          const revision = actualRevision + 1;
          const updatedAt = DateTime.formatIso(yield* DateTime.now);
          const size = byteSize(input.content);
          yield* sql`
            INSERT INTO project_notebook_revisions (project_id, revision, content, size, updated_at)
            VALUES (${input.projectId}, ${revision}, ${input.content}, ${size}, ${updatedAt})
          `.pipe(Effect.mapError(operationError("save", input.projectId)));
          yield* sql`
            DELETE FROM project_notebook_revisions
            WHERE project_id = ${input.projectId} AND revision <= ${revision - PROJECT_NOTEBOOK_REVISION_LIMIT}
          `.pipe(Effect.mapError(operationError("save", input.projectId)));
          return {
            projectId: input.projectId,
            content: input.content,
            updatedAt,
            revision,
          } satisfies ProjectNotebook;
        }),
      )
      .pipe(
        Effect.catchTags({
          SqlError: (cause) => Effect.fail(operationError("save", input.projectId)(cause)),
        }),
      );
    return saved;
  });

  const get: ProjectNotebookService["Service"]["get"] = Effect.fn("ProjectNotebookService.get")(
    function* (projectId) {
      const row = yield* currentRow(projectId);
      return row._tag === "Some" ? Option.some(toNotebook(row.value)) : Option.none();
    },
  );

  const save: ProjectNotebookService["Service"]["save"] = Effect.fn("ProjectNotebookService.save")(
    function* (input) {
      return yield* locks.withLock(input.projectId, saveLocked(input));
    },
  );

  const listRevisions: ProjectNotebookService["Service"]["listRevisions"] = Effect.fn(
    "ProjectNotebookService.listRevisions",
  )(function* (projectId) {
    const rows = yield* sql<NotebookRow>`
      SELECT project_id, revision, content, size, updated_at
      FROM project_notebook_revisions
      WHERE project_id = ${projectId}
      ORDER BY revision DESC
    `.pipe(Effect.mapError(operationError("list-revisions", projectId)));
    return rows.map((row) => ({
      revision: row.revision,
      updatedAt: row.updated_at,
      size: row.size,
    }));
  });

  const getRevision: ProjectNotebookService["Service"]["getRevision"] = Effect.fn(
    "ProjectNotebookService.getRevision",
  )(function* (input) {
    const row = yield* rowForRevision(input);
    if (row._tag === "None") {
      return yield* new ProjectNotebookRevisionNotFoundError({
        projectId: input.projectId,
        revision: input.revision,
      });
    }
    return toRevision(row.value);
  });

  const restoreRevision: ProjectNotebookService["Service"]["restoreRevision"] = Effect.fn(
    "ProjectNotebookService.restoreRevision",
  )(function* (input) {
    return yield* locks.withLock(
      input.projectId,
      Effect.gen(function* () {
        const target = yield* rowForRevision(input).pipe(
          Effect.mapError(operationError("restore-revision", input.projectId)),
        );
        if (target._tag === "None") {
          return yield* new ProjectNotebookRevisionNotFoundError({
            projectId: input.projectId,
            revision: input.revision,
          });
        }
        const current = yield* currentRow(input.projectId);
        const actualRevision = current._tag === "Some" ? current.value.revision : 0;
        if (input.expectedRevision !== undefined && actualRevision !== input.expectedRevision) {
          return yield* new ProjectNotebookConflictError({
            projectId: input.projectId,
            expectedRevision: input.expectedRevision,
            actualRevision,
          });
        }
        return yield* saveLocked({
          projectId: input.projectId,
          content: target.value.content,
          expectedRevision: actualRevision,
        }).pipe(
          Effect.mapError((cause) =>
            cause._tag === "ProjectNotebookOperationError"
              ? new ProjectNotebookOperationError({
                  operation: "restore-revision",
                  projectId: input.projectId,
                  cause: cause.cause,
                })
              : cause,
          ),
        );
      }),
    );
  });

  const append: ProjectNotebookService["Service"]["append"] = Effect.fn(
    "ProjectNotebookService.append",
  )(function* (input) {
    return yield* locks.withLock(
      input.projectId,
      Effect.gen(function* () {
        const current = yield* currentRow(input.projectId).pipe(
          Effect.mapError(operationError("append", input.projectId)),
        );
        const existing = current._tag === "Some" ? current.value.content : "";
        const actualRevision = current._tag === "Some" ? current.value.revision : 0;
        const separator = existing === "" || existing.endsWith("\n") ? "" : "\n";
        return yield* saveLocked({
          projectId: input.projectId,
          content: `${existing}${separator}${input.content}`,
          expectedRevision: actualRevision,
        }).pipe(
          Effect.mapError((cause) =>
            cause._tag === "ProjectNotebookOperationError"
              ? new ProjectNotebookOperationError({
                  operation: "append",
                  projectId: input.projectId,
                  cause: cause.cause,
                })
              : cause,
          ),
        );
      }),
    );
  });

  const replace: ProjectNotebookService["Service"]["replace"] = Effect.fn(
    "ProjectNotebookService.replace",
  )(function* (input) {
    return yield* locks.withLock(
      input.projectId,
      Effect.gen(function* () {
        const current = yield* currentRow(input.projectId).pipe(
          Effect.mapError(operationError("replace", input.projectId)),
        );
        const existing = current._tag === "Some" ? current.value.content : "";
        const actualRevision = current._tag === "Some" ? current.value.revision : 0;
        const index = input.find === "" ? -1 : existing.indexOf(input.find);
        if (index === -1) {
          return yield* new ProjectNotebookMatchNotFoundError({ projectId: input.projectId });
        }
        const content = `${existing.slice(0, index)}${input.replacement}${existing.slice(index + input.find.length)}`;
        return yield* saveLocked({
          projectId: input.projectId,
          content,
          expectedRevision: actualRevision,
        }).pipe(
          Effect.mapError((cause) =>
            cause._tag === "ProjectNotebookOperationError"
              ? new ProjectNotebookOperationError({
                  operation: "replace",
                  projectId: input.projectId,
                  cause: cause.cause,
                })
              : cause,
          ),
        );
      }),
    );
  });

  return ProjectNotebookService.of({
    get,
    save,
    listRevisions,
    getRevision,
    restoreRevision,
    append,
    replace,
  });
});

export const layer = Layer.effect(ProjectNotebookService, make);
