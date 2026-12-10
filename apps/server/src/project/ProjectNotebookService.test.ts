import { ProjectId } from "@ocean/contracts";
import { assert, it } from "@effect/vitest";
import * as NodeSqliteClient from "@ocean/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import { runMigrations } from "../persistence/Migrations.ts";
import * as ProjectNotebookService from "./ProjectNotebookService.ts";

const projectId = ProjectId.make("project-notebook");

const database = NodeSqliteClient.layer({ filename: ":memory:" });
const layer = it.layer(
  Layer.merge(database, ProjectNotebookService.layer.pipe(Layer.provide(database))),
);

layer("ProjectNotebookService", (it) => {
  it.effect("saves and reads back, appending a revision per save", () =>
    Effect.gen(function* () {
      yield* runMigrations();
      const notebooks = yield* ProjectNotebookService.ProjectNotebookService;

      assert.isTrue(Option.isNone(yield* notebooks.get(projectId)));

      const first = yield* notebooks.save({
        projectId,
        content: "first",
        expectedRevision: 0,
      });
      assert.equal(first.revision, 1);
      assert.equal(first.content, "first");

      const second = yield* notebooks.save({
        projectId,
        content: "second",
        expectedRevision: 1,
      });
      assert.equal(second.revision, 2);

      const current = yield* notebooks.get(projectId);
      assert.isTrue(Option.isSome(current));
      if (Option.isSome(current)) {
        assert.equal(current.value.content, "second");
        assert.equal(current.value.revision, 2);
      }

      const revisions = yield* notebooks.listRevisions(projectId);
      assert.deepEqual(
        revisions.map((revision) => revision.revision),
        [2, 1],
      );
      assert.deepEqual(
        revisions.map((revision) => revision.size),
        [6, 5],
      );

      const firstRevision = yield* notebooks.getRevision({ projectId, revision: 1 });
      assert.equal(firstRevision.content, "first");
    }),
  );

  it.effect("limits UTF-8 content for save, append, and replace", () =>
    Effect.gen(function* () {
      const projectId = ProjectId.make("project-notebook-size");
      yield* runMigrations();
      const notebooks = yield* ProjectNotebookService.ProjectNotebookService;
      yield* notebooks.save({ projectId, content: "x", expectedRevision: 0 });
      const oversized = "\u00e9".repeat(524289);
      for (const operation of [
        notebooks.save({ projectId, content: oversized, expectedRevision: 1 }),
        notebooks.append({ projectId, content: oversized }),
        notebooks.replace({ projectId, find: "x", replacement: oversized }),
      ]) {
        const result = yield* operation.pipe(Effect.flip);
        assert.equal(result._tag, "ProjectNotebookTooLargeError");
      }
      const current = yield* notebooks.get(projectId);
      if (Option.isSome(current)) assert.equal(current.value.content, "x");
    }),
  );

  it.effect("rejects a stale expectedRevision with a conflict", () =>
    Effect.gen(function* () {
      const projectId = ProjectId.make("project-notebook-conflict");
      yield* runMigrations();
      const notebooks = yield* ProjectNotebookService.ProjectNotebookService;
      yield* notebooks.save({ projectId, content: "v1", expectedRevision: 0 });

      const exit = yield* notebooks
        .save({ projectId, content: "stale", expectedRevision: 0 })
        .pipe(Effect.exit);
      assert.isTrue(Exit.isFailure(exit));
      if (Exit.isFailure(exit)) {
        const error = exit.cause;
        assert.include(JSON.stringify(error), "ProjectNotebookConflictError");
      }
      const current = yield* notebooks.get(projectId);
      if (Option.isSome(current)) assert.equal(current.value.content, "v1");
    }),
  );

  it.effect("keeps only the last 50 revisions", () =>
    Effect.gen(function* () {
      const projectId = ProjectId.make("project-notebook-cap");
      yield* runMigrations();
      const notebooks = yield* ProjectNotebookService.ProjectNotebookService;
      let revision = 0;
      for (let index = 0; index < 55; index += 1) {
        const saved = yield* notebooks.save({
          projectId,
          content: `v${index + 1}`,
          expectedRevision: revision,
        });
        revision = saved.revision;
      }
      assert.equal(revision, 55);

      const revisions = yield* notebooks.listRevisions(projectId);
      assert.equal(revisions.length, 50);
      assert.equal(revisions[0]?.revision, 55);
      assert.equal(revisions.at(-1)?.revision, 6);

      const dropped = yield* notebooks.getRevision({ projectId, revision: 1 }).pipe(Effect.exit);
      assert.isTrue(Exit.isFailure(dropped));
    }),
  );

  it.effect("restores an earlier revision as a new revision", () =>
    Effect.gen(function* () {
      const projectId = ProjectId.make("project-notebook-restore");
      yield* runMigrations();
      const notebooks = yield* ProjectNotebookService.ProjectNotebookService;
      yield* notebooks.save({ projectId, content: "old", expectedRevision: 0 });
      yield* notebooks.save({ projectId, content: "new", expectedRevision: 1 });

      const restored = yield* notebooks.restoreRevision({
        projectId,
        revision: 1,
        expectedRevision: 2,
      });
      assert.equal(restored.revision, 3);
      assert.equal(restored.content, "old");

      const current = yield* notebooks.get(projectId);
      if (Option.isSome(current)) assert.equal(current.value.content, "old");
    }),
  );

  it.effect("appends and replaces through the service methods MCP uses", () =>
    Effect.gen(function* () {
      const projectId = ProjectId.make("project-notebook-append");
      yield* runMigrations();
      const notebooks = yield* ProjectNotebookService.ProjectNotebookService;

      const appended = yield* notebooks.append({ projectId, content: "alpha" });
      assert.equal(appended.content, "alpha");
      const again = yield* notebooks.append({ projectId, content: "beta" });
      assert.equal(again.content, "alpha\nbeta");

      const replaced = yield* notebooks.replace({
        projectId,
        find: "beta",
        replacement: "gamma",
      });
      assert.equal(replaced.content, "alpha\ngamma");

      const missing = yield* notebooks
        .replace({ projectId, find: "absent", replacement: "x" })
        .pipe(Effect.exit);
      assert.isTrue(Exit.isFailure(missing));
    }),
  );
});
