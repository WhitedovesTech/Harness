import * as NodeSqlite from "node:sqlite";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

const migration = `
  CREATE TABLE users (
    id TEXT PRIMARY KEY,
    email TEXT UNIQUE NOT NULL,
    password_hash TEXT,
    created_at INTEGER NOT NULL,
    verified_at INTEGER,
    last_login INTEGER,
    disabled INTEGER NOT NULL DEFAULT 0,
    vault_version INTEGER NOT NULL DEFAULT 0,
    vault_record TEXT,
    CHECK ((verified_at IS NULL) = (password_hash IS NULL))
  ) STRICT;
  CREATE TABLE admins (
    id TEXT PRIMARY KEY,
    email TEXT UNIQUE NOT NULL,
    password_hash TEXT NOT NULL
  ) STRICT;
  CREATE TABLE sessions (
    token_hash TEXT PRIMARY KEY,
    user_id TEXT REFERENCES users(id) ON DELETE CASCADE,
    admin_id TEXT REFERENCES admins(id) ON DELETE CASCADE,
    expires_at INTEGER NOT NULL,
    CHECK ((user_id IS NULL) != (admin_id IS NULL))
  ) STRICT;
  CREATE INDEX sessions_user ON sessions(user_id);
  CREATE INDEX sessions_expiry ON sessions(expires_at);
  CREATE TABLE challenges (
    id TEXT PRIMARY KEY,
    email TEXT NOT NULL,
    purpose TEXT NOT NULL,
    code_hash TEXT NOT NULL,
    pending_password_hash TEXT,
    expires_at INTEGER NOT NULL,
    attempts INTEGER NOT NULL DEFAULT 0
  ) STRICT;
  CREATE INDEX challenges_expiry ON challenges(expires_at);
  CREATE INDEX challenges_email ON challenges(email, purpose);
  CREATE TABLE rate_limits (
    bucket TEXT PRIMARY KEY,
    attempts INTEGER NOT NULL,
    expires_at INTEGER NOT NULL
  ) STRICT;
  CREATE INDEX rate_limits_expiry ON rate_limits(expires_at);
  CREATE TABLE sign_ins (
    id INTEGER PRIMARY KEY,
    email TEXT NOT NULL,
    kind TEXT NOT NULL,
    ip TEXT NOT NULL,
    outcome TEXT NOT NULL,
    at INTEGER NOT NULL
  ) STRICT;
  CREATE TABLE devices (
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    device_id TEXT NOT NULL,
    os TEXT NOT NULL,
    platform TEXT NOT NULL,
    app_version TEXT NOT NULL,
    last_seen INTEGER NOT NULL,
    PRIMARY KEY (user_id, device_id)
  ) STRICT;
  CREATE TABLE releases (
    id TEXT PRIMARY KEY,
    target TEXT NOT NULL,
    version TEXT NOT NULL,
    notes TEXT NOT NULL,
    signature TEXT NOT NULL,
    filename TEXT NOT NULL,
    size INTEGER NOT NULL,
    created_at INTEGER NOT NULL,
    published_at INTEGER,
    latest INTEGER NOT NULL DEFAULT 0,
    UNIQUE (target, version)
  ) STRICT;
  CREATE UNIQUE INDEX latest_release ON releases(target) WHERE latest = 1;
  CREATE TABLE settings (
    name TEXT PRIMARY KEY,
    value TEXT NOT NULL
  ) STRICT;
  PRAGMA user_version = 1;
`;

function openDatabase(filename: string) {
  const db = new NodeSqlite.DatabaseSync(filename, { timeout: 5_000 });
  const transaction = <A>(body: () => A): A => {
    db.exec("BEGIN IMMEDIATE");
    try {
      const result = body();
      db.exec("COMMIT");
      return result;
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  };
  try {
    db.exec("PRAGMA foreign_keys = ON; PRAGMA trusted_schema = OFF; PRAGMA journal_mode = WAL;");
    transaction(() => {
      const version = db.prepare("PRAGMA user_version").get()?.user_version;
      if (typeof version !== "number" || version > 3) {
        throw new Error("Unsupported Ocean Control database version.");
      }
      if (version === 0) db.exec(migration);
      if (version <= 1)
        db.exec("ALTER TABLE devices ADD COLUMN last_ip TEXT; PRAGMA user_version = 2;");
      if (version <= 2) {
        db.exec("ALTER TABLE releases ADD COLUMN withdrawn_at INTEGER; PRAGMA user_version = 3;");
      }
    });
  } catch (error) {
    db.close();
    throw error;
  }
  return {
    transaction,
    close: () => db.close(),
    run: (sql: string, ...args: NodeSqlite.SQLInputValue[]) => db.prepare(sql).run(...args),
    get: <A>(sql: string, ...args: NodeSqlite.SQLInputValue[]) =>
      db.prepare(sql).get(...args) as A | undefined,
    all: <A>(sql: string, ...args: NodeSqlite.SQLInputValue[]) =>
      db.prepare(sql).all(...args) as A[],
  };
}

export class ControlDatabase extends Context.Service<
  ControlDatabase,
  ReturnType<typeof openDatabase>
>()("@ocean/control/database/ControlDatabase") {}

export const layer = (directory: string) =>
  Layer.effect(
    ControlDatabase,
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      yield* fs.makeDirectory(directory, { recursive: true, mode: 0o700 });
      return yield* Effect.acquireRelease(
        Effect.sync(() => openDatabase(path.join(directory, "control.sqlite"))),
        (database) => Effect.sync(database.close),
      );
    }),
  );
