import {
  TempItemId,
  TempItemNotFoundError,
  TempItemOperationError,
  ThreadId,
  type TempItem,
  type TempItemStatus,
} from "@ocean/contracts";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";
import * as ServerConfig from "../config.ts";

type TempOperation = TempItemOperationError["operation"];
type TempError = TempItemNotFoundError | TempItemOperationError;

interface TempRow {
  readonly id: string;
  readonly name: string;
  readonly source: string;
  readonly path: string;
  readonly created_at: string;
  readonly size_bytes: number;
  readonly thread_id: string | null;
  readonly status: string;
}

export class TempStoreService extends Context.Service<
  TempStoreService,
  {
    readonly create: (input: {
      readonly name: string;
      readonly source: string;
      readonly threadId?: ThreadId | null | undefined;
    }) => Effect.Effect<TempItem, TempItemOperationError>;
    readonly list: () => Effect.Effect<ReadonlyArray<TempItem>, TempItemOperationError>;
    readonly markKept: (id: TempItemId) => Effect.Effect<TempItem, TempError>;
    readonly remove: (id: TempItemId) => Effect.Effect<TempItem, TempError>;
    readonly refreshSize: (id: TempItemId) => Effect.Effect<TempItem, TempError>;
  }
>()("ocean/temp/TempStoreService") {}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const config = yield* ServerConfig.ServerConfig;
  const random = yield* SecureRandom.SecureRandom;

  const operationError = (operation: TempOperation, id?: TempItemId) => (cause: unknown) =>
    new TempItemOperationError({
      operation,
      ...(id === undefined ? {} : { id }),
      cause,
    });

  const toItem = (row: TempRow): TempItem => ({
    id: TempItemId.make(row.id),
    name: row.name,
    source: row.source,
    path: row.path,
    createdAt: row.created_at,
    sizeBytes: row.size_bytes,
    threadId: row.thread_id === null ? null : ThreadId.make(row.thread_id),
    status: row.status === "kept" ? ("kept" as TempItemStatus) : "unreviewed",
  });

  const rowById = Effect.fn("TempStoreService.rowById")(function* (
    id: TempItemId,
    operation: TempOperation,
  ) {
    const rows = yield* sql<TempRow>`
      SELECT id, name, source, path, created_at, size_bytes, thread_id, status
      FROM temp_items
      WHERE id = ${id}
    `.pipe(Effect.mapError(operationError(operation, id)));
    return Option.fromUndefinedOr(rows[0]);
  });

  const requireRow = Effect.fn("TempStoreService.requireRow")(function* (
    id: TempItemId,
    operation: TempOperation,
  ) {
    const row = yield* rowById(id, operation);
    if (Option.isNone(row)) return yield* new TempItemNotFoundError({ id });
    return row.value;
  });

  const computeSize = Effect.fnUntraced(function* (root: string) {
    const exists = yield* fileSystem.exists(root).pipe(Effect.orElseSucceed(() => false));
    if (!exists) return 0;
    let total = 0;
    const pending: Array<string> = [root];
    while (pending.length > 0) {
      const current = pending.pop()!;
      const info = yield* fileSystem.lstat(current).pipe(Effect.orElseSucceed(() => null));
      if (info === null) continue;
      if (info.type === "File") {
        total += Number(info.size);
      } else if (info.type === "Directory") {
        const entries = yield* fileSystem
          .readDirectory(current)
          .pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []));
        for (const entry of entries) pending.push(path.join(current, entry));
      }
    }
    return total;
  });

  const withFreshSize = Effect.fn("TempStoreService.withFreshSize")(function* (row: TempRow) {
    const sizeBytes = yield* computeSize(row.path).pipe(
      Effect.mapError(operationError("list", TempItemId.make(row.id))),
    );
    if (sizeBytes === row.size_bytes) return toItem(row);
    yield* sql`
      UPDATE temp_items SET size_bytes = ${sizeBytes} WHERE id = ${row.id}
    `.pipe(Effect.mapError(operationError("list", TempItemId.make(row.id))));
    return toItem({ ...row, size_bytes: sizeBytes });
  });

  const create: TempStoreService["Service"]["create"] = Effect.fn("TempStoreService.create")(
    function* (input) {
      const id = TempItemId.make(yield* random.uuidV4());
      const itemPath = path.join(config.tempDir, id);
      const createdAt = DateTime.formatIso(yield* DateTime.now);
      yield* fileSystem
        .makeDirectory(config.tempDir, { recursive: true })
        .pipe(Effect.mapError(operationError("create", id)));
      yield* fileSystem.makeDirectory(itemPath).pipe(Effect.mapError(operationError("create", id)));
      yield* sql`
        INSERT INTO temp_items (id, name, source, path, created_at, size_bytes, thread_id, status)
        VALUES (${id}, ${input.name}, ${input.source}, ${itemPath}, ${createdAt}, 0, ${input.threadId ?? null}, 'unreviewed')
      `.pipe(
        Effect.mapError(operationError("create", id)),
        Effect.tapError(() =>
          fileSystem.remove(itemPath, { recursive: true, force: true }).pipe(Effect.ignore),
        ),
      );
      return {
        id,
        name: input.name,
        source: input.source,
        path: itemPath,
        createdAt,
        sizeBytes: 0,
        threadId: input.threadId ?? null,
        status: "unreviewed",
      } satisfies TempItem;
    },
  );

  const list: TempStoreService["Service"]["list"] = Effect.fn("TempStoreService.list")(
    function* () {
      const rows = yield* sql<TempRow>`
      SELECT id, name, source, path, created_at, size_bytes, thread_id, status
      FROM temp_items
      ORDER BY created_at ASC, id ASC
    `.pipe(Effect.mapError(operationError("list")));
      return yield* Effect.forEach(rows, withFreshSize);
    },
  );

  const markKept: TempStoreService["Service"]["markKept"] = Effect.fn("TempStoreService.markKept")(
    function* (id) {
      const row = yield* requireRow(id, "keep");
      yield* sql`
      UPDATE temp_items SET status = 'kept' WHERE id = ${id}
    `.pipe(Effect.mapError(operationError("keep", id)));
      return toItem({ ...row, status: "kept" });
    },
  );

  const remove: TempStoreService["Service"]["remove"] = Effect.fn("TempStoreService.remove")(
    function* (id) {
      const row = yield* requireRow(id, "remove");
      yield* fileSystem
        .remove(row.path, { recursive: true, force: true })
        .pipe(Effect.mapError(operationError("remove", id)));
      yield* sql`
        DELETE FROM temp_items WHERE id = ${id}
      `.pipe(Effect.mapError(operationError("remove", id)));
      return toItem(row);
    },
  );

  const refreshSize: TempStoreService["Service"]["refreshSize"] = Effect.fn(
    "TempStoreService.refreshSize",
  )(function* (id) {
    const row = yield* requireRow(id, "refresh-size");
    const sizeBytes = yield* computeSize(row.path).pipe(
      Effect.mapError(operationError("refresh-size", id)),
    );
    yield* sql`
      UPDATE temp_items SET size_bytes = ${sizeBytes} WHERE id = ${id}
    `.pipe(Effect.mapError(operationError("refresh-size", id)));
    return toItem({ ...row, size_bytes: sizeBytes });
  });

  return TempStoreService.of({ create, list, markKept, remove, refreshSize });
});

export const layer = Layer.effect(TempStoreService, make);
