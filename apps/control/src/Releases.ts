import { ControlTarget, ControlVersion } from "@ocean/contracts/control";
import { compareSemverVersions } from "@ocean/shared/semver";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { Auth } from "./Auth.ts";
import type { ControlConfig } from "./config.ts";
import { newId } from "./crypto.ts";
import { ControlDatabase } from "./database.ts";
import { attempt, attemptAsync, ControlError } from "./errors.ts";
import { verifyUpdateSignature } from "./updateSignature.ts";

export const ReleaseMetadata = Schema.Struct({
  target: ControlTarget,
  version: ControlVersion,
  notes: Schema.String.check(Schema.isMaxLength(2_000)),
  filename: Schema.String.check(
    Schema.isMaxLength(180),
    Schema.isPattern(/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/),
  ),
  signature: Schema.String.check(
    Schema.isMinLength(32),
    Schema.isMaxLength(1_024),
    Schema.isPattern(/^[A-Za-z0-9+/]+={0,2}$/),
  ),
});
type Metadata = typeof ReleaseMetadata.Type;
type Target = typeof ControlTarget.Type;

interface Release {
  readonly id: string;
  readonly target: Target;
  readonly version: string;
  readonly notes: string;
  readonly signature: string;
  readonly filename: string;
  readonly size: number;
  readonly created_at: number;
  readonly published_at: number | null;
  readonly withdrawn_at: number | null;
  readonly latest: number;
}

const make = Effect.fn("Releases.make")(function* (config: ControlConfig) {
  const auth = yield* Auth;
  const db = yield* ControlDatabase;
  const clock = yield* Clock.Clock;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const directory = path.join(config.dataDir, "releases");
  yield* fs.makeDirectory(directory, { recursive: true, mode: 0o700 });

  const upload = Effect.fn("Releases.upload")(function* (
    token: string,
    metadata: Metadata,
    size: number,
    writeFile: (path: string) => Promise<void>,
  ) {
    const id = newId();
    const filename = path.join(directory, id);
    yield* attempt(() => {
      if (
        db.get(
          "SELECT 1 FROM releases WHERE target = ? AND version = ?",
          metadata.target,
          metadata.version,
        )
      ) {
        throw new ControlError({ code: "conflict" });
      }
    });
    yield* Effect.gen(function* () {
      yield* attemptAsync(() => writeFile(filename));
      yield* Effect.gen(function* () {
        const file = yield* fs.open(filename, { flag: "r+" });
        const metadata = yield* file.stat;
        if (metadata.size !== BigInt(size)) return yield* new ControlError({ code: "bad_request" });
        yield* file.sync;
      }).pipe(Effect.scoped);
      yield* auth.adminSession(token);
      // NTREA: verify the staged artifact before making the release visible.
      const publicKey = config.updaterPublicKey;
      const verification = publicKey
        ? yield* attemptAsync(() =>
            verifyUpdateSignature({
              publicKey,
              signature: metadata.signature,
              artifactPath: filename,
              expected: metadata,
            }),
          )
        : "malformed";
      if (verification !== "ok")
        return yield* new ControlError({ code: "bad_request", cause: "invalid_update_signature" });
      yield* attempt(() => {
        const result = db.run(
          "INSERT INTO releases(id,target,version,notes,signature,filename,size,created_at) " +
            "VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(target,version) DO NOTHING",
          id,
          metadata.target,
          metadata.version,
          metadata.notes,
          metadata.signature,
          metadata.filename,
          size,
          clock.currentTimeMillisUnsafe(),
        );
        if (!result.changes) throw new ControlError({ code: "conflict" });
      });
    }).pipe(Effect.onError(() => fs.remove(filename, { force: true }).pipe(Effect.ignore)));
  });

  const publish = Effect.fn("Releases.publish")(function* (id: string) {
    yield* attempt(() =>
      db.transaction(() => {
        const release = db.get<Release>("SELECT * FROM releases WHERE id = ?", id);
        if (!release) throw new ControlError({ code: "not_found" });
        // A withdrawn row's artifact file is gone, so it must not be pointed at again.
        if (release.withdrawn_at !== null) throw new ControlError({ code: "conflict" });
        db.run("UPDATE releases SET latest = 0 WHERE target = ? AND latest = 1", release.target);
        db.run(
          "UPDATE releases SET latest = 1, published_at = COALESCE(published_at, ?) WHERE id = ?",
          clock.currentTimeMillisUnsafe(),
          id,
        );
      }),
    );
  });

  const withdraw = Effect.fn("Releases.withdraw")(function* (id: string) {
    const withdrawn = yield* attempt(() => {
      const release = db.get<{ id: string }>("SELECT id FROM releases WHERE id = ?", id);
      if (!release) throw new ControlError({ code: "not_found" });
      const result = db.run(
        "UPDATE releases SET latest = 0, published_at = NULL, withdrawn_at = COALESCE(withdrawn_at, ?) WHERE id = ?",
        clock.currentTimeMillisUnsafe(),
        id,
      );
      if (!result.changes) throw new ControlError({ code: "not_found" });
      return release;
    });
    const file = path.resolve(directory, withdrawn.id);
    if (!file.startsWith(path.resolve(directory) + path.sep)) {
      return yield* new ControlError({ code: "internal_error" });
    }
    yield* fs
      .remove(file, { force: true })
      .pipe(Effect.mapError(() => new ControlError({ code: "internal_error" })));
  });

  const list = Effect.fn("Releases.list")(function* (page: number) {
    return yield* attempt(() =>
      db.all<Release>(
        "SELECT * FROM releases ORDER BY created_at DESC, id LIMIT 51 OFFSET ?",
        page * 50,
      ),
    );
  });

  const check = Effect.fn("Releases.check")(function* (
    _account: import("./Auth.ts").User,
    target: Target,
    current: string,
  ) {
    return yield* attempt(() => {
      const latest = db.get<Release>(
        "SELECT * FROM releases WHERE target = ? AND latest = 1",
        target,
      );
      if (
        !latest ||
        latest.published_at === null ||
        compareSemverVersions(latest.version, current) <= 0
      ) {
        return undefined;
      }
      return {
        version: latest.version,
        notes: latest.notes,
        pub_date: DateTime.formatIso(DateTime.makeUnsafe(latest.published_at)),
        url: new URL("/v1/downloads/" + latest.id, config.origin).toString(),
        signature: latest.signature,
      };
    });
  });

  const download = Effect.fn("Releases.download")(function* (
    _account: import("./Auth.ts").User,
    id: string,
  ) {
    return yield* attempt(() => {
      const release = db.get<Release>(
        "SELECT * FROM releases WHERE id = ? AND published_at IS NOT NULL",
        id,
      );
      if (!release) throw new ControlError({ code: "not_found" });
      return { ...release, path: path.join(directory, release.id) };
    });
  });

  return { upload, publish, withdraw, list, check, download };
});

export class Releases extends Context.Service<Releases, Effect.Success<ReturnType<typeof make>>>()(
  "@ocean/control/Releases",
) {}
export const layer = (config: ControlConfig) => Layer.effect(Releases, make(config));
