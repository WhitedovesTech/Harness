import * as Schema from "effect/Schema";
import { IsoDateTime, NonNegativeInt, PositiveInt, ProjectId } from "./baseSchemas.ts";

export const ProjectNotebook = Schema.Struct({
  projectId: ProjectId,
  content: Schema.String,
  updatedAt: IsoDateTime,
  revision: NonNegativeInt,
});
export type ProjectNotebook = typeof ProjectNotebook.Type;

export const NotebookRevisionSummary = Schema.Struct({
  revision: PositiveInt,
  updatedAt: IsoDateTime,
  size: NonNegativeInt,
});
export type NotebookRevisionSummary = typeof NotebookRevisionSummary.Type;

export const NotebookRevision = Schema.Struct({
  projectId: ProjectId,
  revision: PositiveInt,
  content: Schema.String,
  updatedAt: IsoDateTime,
  size: NonNegativeInt,
});
export type NotebookRevision = typeof NotebookRevision.Type;

export const ProjectNotebookGetInput = Schema.Struct({
  projectId: ProjectId,
});
export type ProjectNotebookGetInput = typeof ProjectNotebookGetInput.Type;

export const ProjectNotebookSaveInput = Schema.Struct({
  projectId: ProjectId,
  content: Schema.String,
  expectedRevision: NonNegativeInt,
});
export type ProjectNotebookSaveInput = typeof ProjectNotebookSaveInput.Type;

export const ProjectNotebookListRevisionsInput = Schema.Struct({
  projectId: ProjectId,
});
export type ProjectNotebookListRevisionsInput = typeof ProjectNotebookListRevisionsInput.Type;

export const ProjectNotebookListRevisionsResult = Schema.Struct({
  revisions: Schema.Array(NotebookRevisionSummary),
});
export type ProjectNotebookListRevisionsResult = typeof ProjectNotebookListRevisionsResult.Type;

export const ProjectNotebookGetRevisionInput = Schema.Struct({
  projectId: ProjectId,
  revision: PositiveInt,
});
export type ProjectNotebookGetRevisionInput = typeof ProjectNotebookGetRevisionInput.Type;

export const ProjectNotebookRestoreRevisionInput = Schema.Struct({
  projectId: ProjectId,
  revision: PositiveInt,
  expectedRevision: Schema.optional(NonNegativeInt),
});
export type ProjectNotebookRestoreRevisionInput = typeof ProjectNotebookRestoreRevisionInput.Type;

export const PROJECT_NOTEBOOK_MAX_BYTES = 1_048_576;

export class ProjectNotebookTooLargeError extends Schema.TaggedError<ProjectNotebookTooLargeError>()(
  "ProjectNotebookTooLargeError",
  { projectId: ProjectId },
) {
  override get message(): string {
    return `Notebook content exceeds ${PROJECT_NOTEBOOK_MAX_BYTES} bytes.`;
  }
}

export class ProjectNotebookConflictError extends Schema.TaggedError<ProjectNotebookConflictError>()(
  "ProjectNotebookConflictError",
  {
    projectId: ProjectId,
    expectedRevision: NonNegativeInt,
    actualRevision: NonNegativeInt,
  },
) {
  override get message(): string {
    return `Notebook for project ${this.projectId} is at revision ${this.actualRevision}, not ${this.expectedRevision}.`;
  }
}

export class ProjectNotebookRevisionNotFoundError extends Schema.TaggedError<ProjectNotebookRevisionNotFoundError>()(
  "ProjectNotebookRevisionNotFoundError",
  {
    projectId: ProjectId,
    revision: PositiveInt,
  },
) {
  override get message(): string {
    return `Notebook revision ${this.revision} for project ${this.projectId} was not found.`;
  }
}

export class ProjectNotebookMatchNotFoundError extends Schema.TaggedError<ProjectNotebookMatchNotFoundError>()(
  "ProjectNotebookMatchNotFoundError",
  {
    projectId: ProjectId,
  },
) {
  override get message(): string {
    return `The text to replace was not found in the notebook for project ${this.projectId}.`;
  }
}

export class ProjectNotebookOperationError extends Schema.TaggedError<ProjectNotebookOperationError>()(
  "ProjectNotebookOperationError",
  {
    operation: Schema.Literals([
      "get",
      "save",
      "list-revisions",
      "get-revision",
      "restore-revision",
      "append",
      "replace",
    ]),
    projectId: Schema.optional(ProjectId),
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Notebook operation '${this.operation}' failed${this.projectId === undefined ? "" : ` for ${this.projectId}`}.`;
  }
}

export type ProjectNotebookError =
  | ProjectNotebookTooLargeError
  | ProjectNotebookConflictError
  | ProjectNotebookRevisionNotFoundError
  | ProjectNotebookMatchNotFoundError
  | ProjectNotebookOperationError;
