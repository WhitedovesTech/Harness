import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { ProjectId } from "@ocean/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as TestClock from "effect/testing/TestClock";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import { Account } from "../account/Account.ts";
import * as Vault from "./Vault.ts";

const first = ProjectId.make("project-one");
const second = ProjectId.make("project-two");

/** Projects the store knows, by id: `null` for a live one, a time for a deleted one. */
const layerDependencies = (projects: Map<ProjectId, string | null>) =>
  Layer.mergeAll(
    ServerSecretStore.layer.pipe(
      Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "ocean-vault-test-" })),
    ),
    Layer.mock(ProjectStore.ProjectStoreV2)({
      get: (projectId, options) => {
        const deletedAt = projects.get(projectId);
        return Effect.succeed(
          deletedAt === undefined || (deletedAt !== null && options?.includeDeleted !== true)
            ? Option.none()
            : Option.some({ projectId, deletedAt } as ProjectStore.ProjectRow),
        );
      },
      list: (options) =>
        Effect.succeed(
          [...projects]
            .filter(([, deletedAt]) => deletedAt === null || options?.includeDeleted === true)
            .map(([projectId, deletedAt]) => ({ projectId, deletedAt }) as ProjectStore.ProjectRow),
        ),
    }),
  ).pipe(Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)));

/** A fresh vault over the same files, as after a restart. */
const withVault = <A, E, R>(effect: Effect.Effect<A, E, Vault.Vault | R>) =>
  effect.pipe(Effect.provide(Vault.layer));

const secretFiles = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const store = yield* ServerSecretStore.ServerSecretStore;
  const directory = store.directory ?? "";
  const names = yield* fileSystem.readDirectory(directory);
  return yield* Effect.forEach(names, (name) =>
    Effect.map(fileSystem.readFile(path.join(directory, name)), (bytes) => ({ name, bytes })),
  );
});

it.effect("keeps values write-only and encrypted at rest", () =>
  Effect.gen(function* () {
    const value = "kgl_live_9f8e7d6c5b4a";
    const entry = yield* withVault(
      Effect.gen(function* () {
        const vault = yield* Vault.Vault;
        return yield* vault.set({ projectId: first, name: "kaggle", value });
      }),
    );
    const listed = yield* withVault(Vault.Vault.use((vault) => vault.list({ projectId: first })));

    assert.deepStrictEqual(Object.keys(entry).toSorted(), ["createdAt", "name", "updatedAt"]);
    assert.deepStrictEqual(listed, [entry]);
    assert.notInclude(JSON.stringify([entry, listed]), value);
    for (const { name, bytes } of yield* secretFiles) {
      assert.isFalse(Buffer.from(bytes).includes(value), `${name} holds the value in plain text`);
    }
  }).pipe(Effect.provide(layerDependencies(new Map([[first, null]])))),
);

it.effect("scopes names to their project", () =>
  withVault(
    Effect.gen(function* () {
      const vault = yield* Vault.Vault;
      yield* vault.set({ projectId: first, name: "token", value: "value-one" });
      yield* vault.set({ projectId: first, name: "only-here", value: "x-one" });
      yield* vault.set({ projectId: second, name: "token", value: "value-two" });
      const own = yield* vault.read({ projectId: second, names: ["token", "only-here"] });

      assert.deepStrictEqual([...own.values], [["token", "value-two"]]);
      assert.deepStrictEqual(own.missing, ["only-here"]);
      assert.deepStrictEqual(own.available, ["token"]);
      assert.deepStrictEqual(
        (yield* vault.list({ projectId: first })).map((entry) => entry.name),
        ["only-here", "token"],
      );
    }),
  ).pipe(
    Effect.provide(
      layerDependencies(
        new Map([
          [first, null],
          [second, null],
        ]),
      ),
    ),
  ),
);

it.effect("replaces, renames and deletes", () =>
  withVault(
    Effect.gen(function* () {
      const vault = yield* Vault.Vault;
      const created = yield* vault.set({ projectId: first, name: "kaggle", value: "old" });
      yield* TestClock.adjust("1 minute");
      const replaced = yield* vault.set({ projectId: first, name: "kaggle", value: "new" });
      assert.strictEqual(replaced.createdAt, created.createdAt);
      assert.notStrictEqual(replaced.updatedAt, created.updatedAt);
      assert.strictEqual(
        (yield* vault.read({ projectId: first, names: ["kaggle"] })).values.get("kaggle"),
        "new",
      );

      yield* vault.set({ projectId: first, name: "github", value: "gh" });
      const clash = yield* Effect.flip(
        vault.rename({ projectId: first, name: "kaggle", newName: "github" }),
      );
      assert.strictEqual(clash.reason, "already_exists");
      const missing = yield* Effect.flip(
        vault.rename({ projectId: first, name: "nope", newName: "other" }),
      );
      assert.strictEqual(missing.reason, "not_found");

      const renamed = yield* vault.rename({ projectId: first, name: "kaggle", newName: "kg" });
      assert.strictEqual(renamed.name, "kg");
      assert.strictEqual(
        (yield* vault.read({ projectId: first, names: ["kg"] })).values.get("kg"),
        "new",
      );

      yield* vault.remove({ projectId: first, name: "kg" });
      yield* vault.remove({ projectId: first, name: "github" });
      assert.strictEqual(
        (yield* Effect.flip(vault.remove({ projectId: first, name: "kg" }))).reason,
        "not_found",
      );
      // Nothing left to keep: the file goes with its last secret.
      assert.strictEqual(
        (yield* secretFiles).filter(({ name }) => /^vault-[0-9a-f]{32}\.bin$/.test(name)).length,
        0,
      );
    }),
  ).pipe(Effect.provide(layerDependencies(new Map([[first, null]])))),
);

it.effect("refuses a project that is deleted or unknown", () =>
  withVault(
    Effect.gen(function* () {
      const vault = yield* Vault.Vault;
      for (const projectId of [first, ProjectId.make("project-missing")]) {
        const errors = yield* Effect.all([
          Effect.flip(vault.list({ projectId })),
          Effect.flip(vault.set({ projectId, name: "kaggle", value: "v" })),
          Effect.flip(vault.read({ projectId, names: ["kaggle"] })),
        ]);
        assert.deepStrictEqual(
          errors.map((error) => error.reason),
          ["project_not_found", "project_not_found", "project_not_found"],
        );
      }
    }),
  ).pipe(Effect.provide(layerDependencies(new Map([[first, "2026-01-01T00:00:00.000Z"]])))),
);

const sweepProjects = new Map<ProjectId, string | null>([
  [first, null],
  [second, null],
]);

it.effect("keeps a project's .env file after deletion and makes it available on restore", () =>
  Effect.gen(function* () {
    const vaultFiles = Effect.map(secretFiles, (files) =>
      files.filter(({ name }) => /^vault-[0-9a-f]{32}\.bin$/.test(name)),
    );
    yield* withVault(
      Effect.gen(function* () {
        const vault = yield* Vault.Vault;
        yield* vault.set({ projectId: first, name: "kaggle", value: "v1" });
        yield* vault.set({ projectId: second, name: "kaggle", value: "v2" });
      }),
    );
    assert.lengthOf(yield* vaultFiles, 2);

    sweepProjects.set(first, "2026-01-01T00:00:00.000Z");
    yield* withVault(Effect.void);
    assert.lengthOf(yield* vaultFiles, 2);
    const kept = yield* withVault(
      Vault.Vault.use((vault) => vault.read({ projectId: second, names: ["kaggle"] })),
    );
    assert.strictEqual(kept.values.get("kaggle"), "v2");
    sweepProjects.set(first, null);
    const restored = yield* withVault(
      Vault.Vault.use((vault) => vault.read({ projectId: first, names: ["kaggle"] })),
    );
    assert.strictEqual(restored.values.get("kaggle"), "v1");
  }).pipe(Effect.provide(layerDependencies(sweepProjects))),
);

it.effect("includes Account Vault entries across projects and lets project .env override", () =>
  withVault(
    Effect.gen(function* () {
      const vault = yield* Vault.Vault;
      yield* vault.set({ projectId: first, name: "SHARED", value: "project-override" });
      yield* vault.set({ projectId: second, name: "LOCAL_ONLY", value: "local" });

      assert.deepStrictEqual(
        (yield* vault.list({ projectId: first })).map((entry) => entry.name),
        ["SHARED"],
      );
      assert.deepStrictEqual(
        (yield* vault.list({ projectId: first, includeAccount: true })).map((entry) => entry.name),
        ["ACCOUNT_ONLY", "SHARED"],
      );

      const firstRead = yield* vault.read({
        projectId: first,
        names: ["SHARED", "ACCOUNT_ONLY", "LOCAL_ONLY"],
      });
      assert.deepStrictEqual(
        [...firstRead.values],
        [
          ["SHARED", "project-override"],
          ["ACCOUNT_ONLY", "account-secret"],
        ],
      );
      assert.deepStrictEqual(firstRead.missing, ["LOCAL_ONLY"]);

      const secondRead = yield* vault.read({
        projectId: second,
        names: ["SHARED", "ACCOUNT_ONLY"],
      });
      assert.deepStrictEqual(
        [...secondRead.values],
        [
          ["SHARED", "account-shared"],
          ["ACCOUNT_ONLY", "account-secret"],
        ],
      );
    }),
  ).pipe(
    Effect.provide(
      Layer.mergeAll(
        layerDependencies(
          new Map([
            [first, null],
            [second, null],
          ]),
        ),
        Layer.mock(Account)({
          vaultEntries: Effect.succeed({
            SHARED: {
              value: "account-shared",
              createdAt: "2026-01-01T00:00:00.000Z",
              updatedAt: "2026-01-01T00:00:00.000Z",
            },
            ACCOUNT_ONLY: {
              value: "account-secret",
              createdAt: "2026-01-01T00:00:00.000Z",
              updatedAt: "2026-01-01T00:00:00.000Z",
            },
          }),
        }),
      ),
    ),
  ),
);
