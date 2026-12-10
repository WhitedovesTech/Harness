import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`
    CREATE TABLE IF NOT EXISTS temp_items (
      id TEXT NOT NULL PRIMARY KEY,
      name TEXT NOT NULL,
      source TEXT NOT NULL,
      path TEXT NOT NULL,
      created_at TEXT NOT NULL,
      size_bytes INTEGER NOT NULL,
      thread_id TEXT,
      status TEXT NOT NULL
    )
  `;
});
