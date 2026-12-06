// A project's named secrets: values go in from a client and out only to `VaultRunner`, as
// environment variables of a command whose output is redacted. One AES-256-GCM blob per project,
// bound to its project id. The key sits beside the blob: it protects a copied file, not a reader
// of the secrets directory.
import {
  type ProjectId,
  VAULT_MAX_ENTRIES_PER_PROJECT,
  VaultError,
  type VaultEntry,
  type VaultSecretName,
} from "@ocean/contracts";
import * as Context from "effect/Context";
import * as Aead from "effect/crypto/Aead";
import * as Digest from "effect/crypto/Digest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Hex from "effect/encoding/Hex";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";

const KEY_NAME = "vault-key";
const FILE_PREFIX = "vault-";
const FILE_PATTERN = /^(vault-[0-9a-f]{32})\.bin$/;
const NONCE_BYTES = 12;

const StoredEntries = Schema.fromJsonString(
  Schema.Struct({
    entries: Schema.Record(
      Schema.String,
      Schema.Struct({ value: Schema.String, createdAt: Schema.String, updatedAt: Schema.String }),
    ),
  }),
);
const encodeStored = Schema.encodeEffect(StoredEntries);
const decodeStored = Schema.decodeUnknownEffect(StoredEntries);

interface StoredEntry {
  readonly value: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}
type Entries = ReadonlyMap<string, StoredEntry>;

const toEntry = (name: string, stored: StoredEntry): VaultEntry => ({
  name: name as VaultSecretName,
  createdAt: stored.createdAt,
  updatedAt: stored.updatedAt,
});

export class Vault extends Context.Service<
  Vault,
  {
    /** Names and timestamps, by name. */
    readonly list: (input: {
      readonly projectId: ProjectId;
    }) => Effect.Effect<ReadonlyArray<VaultEntry>, VaultError>;
    /** Creates the secret or replaces its value. */
    readonly set: (input: {
      readonly projectId: ProjectId;
      readonly name: VaultSecretName;
      readonly value: string;
    }) => Effect.Effect<VaultEntry, VaultError>;
    readonly rename: (input: {
      readonly projectId: ProjectId;
      readonly name: VaultSecretName;
      readonly newName: VaultSecretName;
    }) => Effect.Effect<VaultEntry, VaultError>;
    readonly remove: (input: {
      readonly projectId: ProjectId;
      readonly name: VaultSecretName;
    }) => Effect.Effect<void, VaultError>;
    /** Server-internal, for `VaultRunner` only: no transport may return what this reads. */
    readonly read: (input: {
      readonly projectId: ProjectId;
      readonly names: ReadonlyArray<string>;
    }) => Effect.Effect<
      {
        readonly values: ReadonlyMap<string, string>;
        readonly missing: ReadonlyArray<string>;
        readonly available: ReadonlyArray<string>;
      },
      VaultError
    >;
  }
>()("ocean/vault/Vault") {}

const make = Effect.gen(function* () {
  const store = yield* ServerSecretStore.ServerSecretStore;
  const fileSystem = yield* FileSystem.FileSystem;
  const projects = yield* ProjectStore.ProjectStoreV2;
  const aead = yield* Aead.Aead;
  const digest = yield* Digest.Digest;
  const random = yield* SecureRandom.SecureRandom;

  const key = yield* store.getOrCreateRandom(KEY_NAME, 32).pipe(
    Effect.flatMap((bytes) => Aead.key(Aead.aes256Gcm, bytes)),
    Effect.orDie,
  );

  const fileNameFor = (projectId: ProjectId) =>
    digest
      .digest(Digest.sha256, new TextEncoder().encode(projectId))
      .pipe(Effect.map((hash) => `${FILE_PREFIX}${Hex.encode(hash).slice(0, 32)}`));
  const storeFailed = (cause: unknown) => new VaultError({ reason: "store_failed", cause });

  const load = Effect.fn("Vault.load")(function* (projectId: ProjectId) {
    const bytes = yield* store.get(yield* fileNameFor(projectId));
    if (Option.isNone(bytes)) return new Map<string, StoredEntry>() as Entries;
    const plain = yield* aead.decrypt(key, bytes.value.subarray(NONCE_BYTES), {
      nonce: bytes.value.subarray(0, NONCE_BYTES),
      aad: new TextEncoder().encode(projectId),
    });
    const decoded = yield* decodeStored(new TextDecoder().decode(plain));
    return new Map(Object.entries(decoded.entries)) as Entries;
  }, Effect.mapError(storeFailed));

  const save = Effect.fn("Vault.save")(function* (projectId: ProjectId, entries: Entries) {
    const name = yield* fileNameFor(projectId);
    if (entries.size === 0) return yield* store.remove(name);
    const nonce = yield* random.randomBytes(NONCE_BYTES);
    const json = yield* encodeStored({ entries: Object.fromEntries(entries) });
    const sealed = yield* aead.encrypt(key, new TextEncoder().encode(json), {
      nonce,
      aad: new TextEncoder().encode(projectId),
    });
    const blob = new Uint8Array(NONCE_BYTES + sealed.byteLength);
    blob.set(nonce, 0);
    blob.set(sealed, NONCE_BYTES);
    yield* store.set(name, blob);
  }, Effect.mapError(storeFailed));

  // A read-modify-write of one blob must not interleave with another.
  const lock = yield* Semaphore.make(1);
  const inProject = <A>(
    projectId: ProjectId,
    effect: (entries: Entries) => Effect.Effect<A, VaultError>,
  ) =>
    projects.get(projectId).pipe(
      Effect.mapError(storeFailed),
      Effect.flatMap(
        Option.match({
          onNone: () => Effect.fail(new VaultError({ reason: "project_not_found" })),
          onSome: () => load(projectId).pipe(Effect.flatMap(effect)),
        }),
      ),
      lock.withPermits(1),
    );
  const now = Effect.map(DateTime.now, DateTime.formatIso);

  const list: Vault["Service"]["list"] = Effect.fn("Vault.list")(function* ({ projectId }) {
    return yield* inProject(projectId, (entries) =>
      Effect.succeed(
        [...entries]
          .map(([name, stored]) => toEntry(name, stored))
          .toSorted((left, right) => left.name.localeCompare(right.name)),
      ),
    );
  });

  const set: Vault["Service"]["set"] = Effect.fn("Vault.set")(function* ({
    projectId,
    name,
    value,
  }) {
    return yield* inProject(projectId, (entries) =>
      Effect.gen(function* () {
        const existing = entries.get(name);
        if (existing === undefined && entries.size >= VAULT_MAX_ENTRIES_PER_PROJECT) {
          return yield* new VaultError({ reason: "too_many" });
        }
        const stamp = yield* now;
        const stored = { value, createdAt: existing?.createdAt ?? stamp, updatedAt: stamp };
        yield* save(projectId, new Map(entries).set(name, stored));
        return toEntry(name, stored);
      }),
    );
  });

  const rename: Vault["Service"]["rename"] = Effect.fn("Vault.rename")(function* ({
    projectId,
    name,
    newName,
  }) {
    return yield* inProject(projectId, (entries) =>
      Effect.gen(function* () {
        const existing = entries.get(name);
        if (existing === undefined) return yield* new VaultError({ reason: "not_found" });
        if (newName === name) return toEntry(name, existing);
        if (entries.has(newName)) return yield* new VaultError({ reason: "already_exists" });
        const renamed = { ...existing, updatedAt: yield* now };
        const next = new Map(entries);
        next.delete(name);
        yield* save(projectId, next.set(newName, renamed));
        return toEntry(newName, renamed);
      }),
    );
  });

  const remove: Vault["Service"]["remove"] = Effect.fn("Vault.remove")(function* ({
    projectId,
    name,
  }) {
    yield* inProject(projectId, (entries) =>
      Effect.gen(function* () {
        if (!entries.has(name)) return yield* new VaultError({ reason: "not_found" });
        const next = new Map(entries);
        next.delete(name);
        yield* save(projectId, next);
      }),
    );
  });

  const read: Vault["Service"]["read"] = Effect.fn("Vault.read")(function* ({ projectId, names }) {
    return yield* inProject(projectId, (entries) =>
      Effect.succeed({
        values: new Map(
          names.flatMap((name) => {
            const stored = entries.get(name);
            return stored === undefined ? [] : [[name, stored.value] as const];
          }),
        ),
        missing: names.filter((name) => !entries.has(name)),
        available: [...entries.keys()].toSorted((left, right) => left.localeCompare(right)),
      }),
    );
  });

  // A project is deleted without telling this service, so its file is removed here instead; until
  // then no call reaches it, because every call first checks the project is still there. Only a
  // project known to be deleted loses its file: one that is merely missing from a read is kept.
  const sweep = Effect.gen(function* () {
    if (store.directory === undefined) return;
    const deleted = new Set<string>();
    for (const project of yield* projects.list({ includeDeleted: true })) {
      if (project.deletedAt !== null) deleted.add(yield* fileNameFor(project.projectId));
    }
    let removed = 0;
    for (const file of yield* fileSystem.readDirectory(store.directory)) {
      const name = FILE_PATTERN.exec(file)?.[1];
      if (name === undefined || !deleted.has(name)) continue;
      yield* store.remove(name).pipe(lock.withPermits(1));
      removed += 1;
    }
    yield* Effect.annotateCurrentSpan({ "vault.orphans_removed": removed });
  }).pipe(
    Effect.catchCause((cause) =>
      Effect.logWarning("Could not sweep deleted projects' vaults", cause),
    ),
    Effect.withSpan("Vault.sweep"),
  );
  yield* sweep;
  yield* sweep.pipe(
    Effect.delay("1 hour"),
    Effect.repeat(Schedule.spaced("1 hour")),
    Effect.forkScoped,
  );

  return Vault.of({ list, set, rename, remove, read });
});

export const layer = Layer.effect(Vault, make);
