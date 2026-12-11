// @effect-diagnostics-next-line nodeBuiltinImport:off -- Windows junctions (no admin needed) are not exposed by Effect FileSystem.
import * as NodeFSP from "node:fs/promises";
import { ThreadId } from "@ocean/contracts";
import { assert, it } from "@effect/vitest";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeSqliteClient from "@ocean/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as ServerConfig from "../config.ts";
import { runMigrations } from "../persistence/Migrations.ts";
import * as TempStoreService from "./TempStoreService.ts";

const threadId = ThreadId.make("thread-temp-store");
const database = NodeSqliteClient.layer({ filename: ":memory:" });
const serverConfig = ServerConfig.layerTest(process.cwd(), {
  prefix: "ocean-temp-store-",
}).pipe(Layer.provide(NodeServices.layer));
const infra = Layer.mergeAll(database, NodeServices.layer, NodeCrypto.layer, serverConfig);
const underTest = infra.pipe(Layer.provideMerge(TempStoreService.layer.pipe(Layer.provide(infra))));

const run = <A, E, R>(program: Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    yield* runMigrations();
    return yield* program;
  }).pipe(Effect.provide(underTest));

it.effect("create makes a folder under the test base dir, unreviewed", () =>
  run(
    Effect.gen(function* () {
      const temp = yield* TempStoreService.TempStoreService;
      const config = yield* ServerConfig.ServerConfig;
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;

      const item = yield* temp.create({
        name: "skill-repo",
        source: "https://example.invalid/skill.git",
        threadId,
      });
      assert.equal(item.status, "unreviewed");
      assert.equal(item.name, "skill-repo");
      assert.equal(item.threadId, threadId);
      assert.equal(item.sizeBytes, 0);
      assert.isTrue(item.path.startsWith(config.tempDir + path.sep));
      assert.isTrue(yield* fs.exists(item.path));
    }),
  ),
);

it.effect("list shows size and status after downloads land", () =>
  run(
    Effect.gen(function* () {
      const temp = yield* TempStoreService.TempStoreService;
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;

      const item = yield* temp.create({ name: "fixture", source: "a test fixture", threadId });
      yield* fs.writeFileString(path.join(item.path, "data.txt"), "hello");
      yield* fs.makeDirectory(path.join(item.path, "sub"));
      yield* fs.writeFileString(path.join(item.path, "sub", "more.txt"), "world!");

      const refreshed = yield* temp.refreshSize(item.id);
      assert.equal(refreshed.sizeBytes, 11);

      const listed = (yield* temp.list()).find((candidate) => candidate.id === item.id);
      assert.equal(listed?.sizeBytes, 11);
      assert.equal(listed?.status, "unreviewed");
    }),
  ),
);

it.effect("keep flips the status to kept", () =>
  run(
    Effect.gen(function* () {
      const temp = yield* TempStoreService.TempStoreService;
      const item = yield* temp.create({ name: "tool", source: "local tool", threadId });

      const kept = yield* temp.markKept(item.id);
      assert.equal(kept.status, "kept");

      const listed = (yield* temp.list()).find((candidate) => candidate.id === item.id);
      assert.equal(listed?.status, "kept");
    }),
  ),
);

it.effect("remove deletes the folder and the row", () =>
  run(
    Effect.gen(function* () {
      const temp = yield* TempStoreService.TempStoreService;
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const item = yield* temp.create({ name: "gone", source: "temp download", threadId });
      yield* fs.writeFileString(path.join(item.path, "file.txt"), "x");

      yield* temp.remove(item.id);

      assert.isFalse(yield* fs.exists(item.path));
      assert.isUndefined((yield* temp.list()).find((candidate) => candidate.id === item.id));

      const again = yield* temp.remove(item.id).pipe(Effect.exit);
      assert.isTrue(Exit.isFailure(again));
    }),
  ),
);

it.effect("nothing is auto-deleted", () =>
  run(
    Effect.gen(function* () {
      const temp = yield* TempStoreService.TempStoreService;
      const fs = yield* FileSystem.FileSystem;
      const first = yield* temp.create({ name: "first", source: "a", threadId });
      const second = yield* temp.create({ name: "second", source: "b", threadId });
      yield* temp.markKept(second.id);

      for (let attempt = 0; attempt < 3; attempt += 1) {
        const listed = yield* temp.list();
        assert.isDefined(listed.find((candidate) => candidate.id === first.id));
        assert.isDefined(listed.find((candidate) => candidate.id === second.id));
      }
      assert.isTrue(yield* fs.exists(first.path));
      assert.isTrue(yield* fs.exists(second.path));
      const secondListed = (yield* temp.list()).find((candidate) => candidate.id === second.id);
      assert.equal(secondListed?.status, "kept");
    }),
  ),
);

it.effect("does not follow directory links when sizing or removing an item", () =>
  run(
    Effect.gen(function* () {
      const temp = yield* TempStoreService.TempStoreService;
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const outside = yield* temp.create({ name: "outside", source: "test" });
      const item = yield* temp.create({ name: "link", source: "test" });
      yield* fs.writeFileString(path.join(outside.path, "data"), "outside");
      yield* Effect.promise(() =>
        NodeFSP.symlink(outside.path, path.join(item.path, "link"), "junction"),
      );
      const sized = yield* temp.refreshSize(item.id);
      assert.equal(sized.sizeBytes, 0);
      yield* temp.remove(item.id);
      assert.isTrue(yield* fs.exists(path.join(outside.path, "data")));
    }),
  ),
);
