import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { ProjectId, ThreadId } from "@ocean/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";

import * as HostProcess from "@ocean/shared/HostProcess";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as Vault from "./Vault.ts";
import * as VaultRunner from "./VaultRunner.ts";

const onWindows = HostProcess.Platform.defaultValue() === "win32";
const first = ProjectId.make("project-one");
const second = ProjectId.make("project-two");
const firstThread = ThreadId.make("thread-one");
const secondThread = ThreadId.make("thread-two");

const value = "tok_ABCDEF0123456789";
const other = "second-secret-value";

// What a command prints, written for the shell the runner picks on this platform.
const shell = {
  printVariable: (variable: string) =>
    onWindows ? `Write-Output $env:${variable}` : `echo "$${variable}"`,
  printTwice: (variable: string) =>
    onWindows
      ? `Write-Output $env:${variable}; Write-Output $env:${variable}`
      : `echo "$${variable}"; echo "$${variable}"`,
  printSplit: (head: string, tail: string) =>
    onWindows
      ? `[Console]::Out.Write('${head}'); [Console]::Out.Flush(); Start-Sleep -Milliseconds 400; [Console]::Out.Write('${tail}')`
      : `printf '%s' '${head}'; sleep 0.4; printf '%s' '${tail}'`,
  printToStderr: (variable: string) =>
    onWindows ? `[Console]::Error.Write($env:${variable})` : `echo "$${variable}" >&2`,
  printPaddedThenValue: (variable: string, padding: number) =>
    onWindows
      ? `[Console]::Out.Write('x' * ${padding}); [Console]::Out.Write($env:${variable})`
      : `head -c ${padding} /dev/zero | tr '\\0' x; printf '%s' "$${variable}"`,
  exit: (code: number) => `exit ${code}`,
  printDirectory: onWindows ? "(Get-Location).Path" : "pwd",
};

const layerTest = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const workspace = yield* fileSystem.makeTempDirectoryScoped({ prefix: "ocean-vault-run-" });
  const otherWorkspace = yield* fileSystem.makeTempDirectoryScoped({ prefix: "ocean-vault-run-" });
  yield* fileSystem.makeDirectory(path.join(workspace, "sub"));
  const outside = yield* fileSystem.makeTempDirectoryScoped({ prefix: "ocean-vault-outside-" });

  const roots = new Map([
    [first, workspace],
    [second, otherWorkspace],
  ]);
  const threads = new Map([
    [firstThread, first],
    [secondThread, second],
  ]);
  const projects = Layer.mock(ProjectStore.ProjectStoreV2)({
    get: (projectId) =>
      Effect.succeed(
        roots.has(projectId)
          ? Option.some({
              projectId,
              deletedAt: null,
              workspaceRoot: roots.get(projectId)!,
            } as ProjectStore.ProjectRow)
          : Option.none(),
      ),
    list: () =>
      Effect.succeed(
        [...roots].map(
          ([projectId, workspaceRoot]) =>
            ({ projectId, deletedAt: null, workspaceRoot }) as ProjectStore.ProjectRow,
        ),
      ),
  });
  const threadService = Layer.mock(ThreadManagementService.ThreadManagementService)({
    getThreadShell: (threadId) =>
      Effect.succeed(
        threads.has(threadId)
          ? ({
              threadId,
              projectId: threads.get(threadId)!,
              deletedAt: null,
              worktreePath: null,
            } as never)
          : null,
      ),
  });
  const dependencies = Layer.mergeAll(
    ServerSecretStore.layer.pipe(
      Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "ocean-vault-run-test-" })),
    ),
    projects,
    threadService,
    ProcessRunner.layer,
  ).pipe(Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)));
  const vaultLayer = Vault.layer.pipe(Layer.provideMerge(dependencies));
  const runnerLayer = VaultRunner.layer.pipe(Layer.provideMerge(vaultLayer));
  const context = yield* Layer.build(runnerLayer);
  return { context, workspace, otherWorkspace, outside };
});

const withRunner = <A, E>(
  body: (
    paths: { workspace: string; otherWorkspace: string; outside: string },
    runner: VaultRunner.VaultRunner["Service"],
    vault: Vault.Vault["Service"],
  ) => Effect.Effect<A, E>,
) =>
  Effect.scoped(
    Effect.gen(function* () {
      const { context, ...paths } = yield* layerTest;
      return yield* Effect.provideContext(
        Effect.gen(function* () {
          const runner = yield* VaultRunner.VaultRunner;
          const vault = yield* Vault.Vault;
          return yield* body(paths, runner, vault);
        }),
        context,
      );
    }),
  ).pipe(Effect.provide(NodeServices.layer));

const seed = (vault: Vault.Vault["Service"]) =>
  Effect.gen(function* () {
    yield* vault.set({ projectId: first, name: "kaggle", value });
    yield* vault.set({ projectId: first, name: "github", value: other });
    yield* vault.set({ projectId: second, name: "kaggle", value: "project-two-value" });
  });

it.effect("injects the value as an environment variable and redacts it from output", () =>
  withRunner((_, runner, vault) =>
    Effect.gen(function* () {
      yield* seed(vault);
      const result = yield* runner.run({
        threadId: firstThread,
        command: shell.printVariable("KAGGLE_KEY"),
        env: { KAGGLE_KEY: "kaggle" },
      });
      assert.strictEqual(result.exitCode, 0);
      assert.notInclude(result.stdout, value);
      assert.include(result.stdout, "[redacted:kaggle]");
    }),
  ),
);

it.effect("redacts a value that appears twice and one printed to stderr", () =>
  withRunner((_, runner, vault) =>
    Effect.gen(function* () {
      yield* seed(vault);
      const twice = yield* runner.run({
        threadId: firstThread,
        command: shell.printTwice("A"),
        env: { A: "kaggle" },
      });
      assert.notInclude(twice.stdout, value);
      assert.strictEqual(twice.stdout.split("[redacted:kaggle]").length - 1, 2);

      const errored = yield* runner.run({
        threadId: firstThread,
        command: shell.printToStderr("A"),
        env: { A: "kaggle" },
      });
      assert.notInclude(errored.stderr, value);
      assert.include(errored.stderr, "[redacted:kaggle]");
    }),
  ),
);

it.effect("redacts a value split across separate writes", () =>
  withRunner((_, runner, vault) =>
    Effect.gen(function* () {
      yield* seed(vault);
      const result = yield* runner.run({
        threadId: firstThread,
        command: shell.printSplit(value.slice(0, 8), value.slice(8)),
        env: { A: "kaggle" },
      });
      assert.notInclude(result.stdout, value);
      assert.notInclude(result.stdout, value.slice(0, 8));
      assert.include(result.stdout, "[redacted:kaggle]");
    }),
  ),
);

it.effect("discards output past the capture limit instead of showing a cut value", () =>
  withRunner((_, runner, vault) =>
    Effect.gen(function* () {
      yield* seed(vault);
      // The value starts 6 bytes before the 1 MiB capture limit, so only a fragment is captured.
      const result = yield* runner.run({
        threadId: firstThread,
        command: shell.printPaddedThenValue("A", 1_048_570),
        env: { A: "kaggle" },
      });
      assert.isTrue(result.truncated);
      assert.strictEqual(result.stdout, "[output exceeded limit and was discarded]");
      assert.notInclude(result.stdout, value.slice(0, 4));
    }),
  ),
);

it.effect("returns the exit code", () =>
  withRunner((_, runner, vault) =>
    Effect.gen(function* () {
      yield* seed(vault);
      const result = yield* runner.run({
        threadId: firstThread,
        command: shell.exit(3),
        env: { A: "kaggle" },
      });
      assert.strictEqual(result.exitCode, 3);
    }),
  ),
);

it.effect("names the available secrets when one is unknown", () =>
  withRunner((_, runner, vault) =>
    Effect.gen(function* () {
      yield* seed(vault);
      const error = yield* Effect.flip(
        runner.run({
          threadId: firstThread,
          command: shell.printVariable("A"),
          env: { A: "nope" },
        }),
      );
      assert.strictEqual(error.reason, "unknown_secret");
      assert.include(error.message, "nope");
      assert.include(error.message, "kaggle");
      assert.include(error.message, "github");
      assert.notInclude(error.message, value);
    }),
  ),
);

it.effect("only sees the calling thread's project", () =>
  withRunner((_, runner, vault) =>
    Effect.gen(function* () {
      yield* seed(vault);
      const error = yield* Effect.flip(
        runner.run({
          threadId: secondThread,
          command: shell.printVariable("A"),
          env: { A: "github" },
        }),
      );
      assert.strictEqual(error.reason, "unknown_secret");
      assert.deepStrictEqual(error.available, ["kaggle"]);

      const result = yield* runner.run({
        threadId: secondThread,
        command: shell.printVariable("A"),
        env: { A: "kaggle" },
      });
      assert.include(result.stdout, "[redacted:kaggle]");
      assert.notInclude(result.stdout, value);
    }),
  ),
);

it.effect("refuses an unknown thread", () =>
  withRunner((_, runner) =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(
        runner.run({
          threadId: ThreadId.make("thread-missing"),
          command: shell.printVariable("A"),
          env: { A: "kaggle" },
        }),
      );
      assert.strictEqual(error.reason, "thread_not_found");
    }),
  ),
);

it.effect("keeps cwd inside the thread's workspace", () =>
  withRunner(({ otherWorkspace, outside }, runner, vault) =>
    Effect.gen(function* () {
      yield* seed(vault);
      const run = (cwd: string) =>
        runner.run({
          threadId: firstThread,
          command: shell.printDirectory,
          env: { A: "kaggle" },
          cwd,
        });

      for (const cwd of ["..", outside, otherWorkspace, "sub/../.."]) {
        assert.strictEqual((yield* Effect.flip(run(cwd))).reason, "cwd_outside_workspace", cwd);
      }
      assert.strictEqual((yield* Effect.flip(run("missing-folder"))).reason, "cwd_not_found");

      const inside = yield* run("sub");
      assert.strictEqual(inside.exitCode, 0);
      assert.match(inside.stdout.trim().replaceAll("\\", "/").toLowerCase(), /\/sub$/);
    }),
  ),
);
