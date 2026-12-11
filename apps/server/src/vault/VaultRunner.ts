// Runs an agent's shell command with named vault secrets in its environment and hands back its
// output with every occurrence of those values removed. Redaction stops an accidental print; a
// command the agent writes can still send a value elsewhere, so what may run is the caller's
// business (the MCP tool requires a full-access thread).
import type { OrchestratorMcpVaultRunResult, ThreadId } from "@ocean/contracts";
import * as HostProcess from "@ocean/shared/HostProcess";
import { windowsPowerShellPath } from "@ocean/shared/windowsSystem";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ProcessRunner from "../processRunner.ts";
import { isWithinRoot } from "../workspace/KnownWorkspaces.ts";
import * as Vault from "./Vault.ts";

const DEFAULT_TIMEOUT_MS = 120_000;
// What the process may print before the rest is dropped, then what the agent is shown.
const CAPTURE_BYTES = 1_048_576;
const RESULT_MAX_CHARS = 60_000;
const OUTPUT_DISCARDED = "[output exceeded limit and was discarded]";

export class VaultRunError extends Schema.TaggedError<VaultRunError>()("VaultRunError", {
  reason: Schema.Literals([
    "thread_not_found",
    "unknown_secret",
    "vault_unavailable",
    "cwd_not_found",
    "cwd_outside_workspace",
    "run_failed",
  ]),
  /** Names the thread's project has no secret for. */
  missing: Schema.optionalKey(Schema.Array(Schema.String)),
  available: Schema.optionalKey(Schema.Array(Schema.String)),
  cause: Schema.optionalKey(Schema.Defect()),
}) {
  override get message(): string {
    switch (this.reason) {
      case "thread_not_found":
        return "The calling thread or its project was not found.";
      case "unknown_secret": {
        const available = this.available ?? [];
        return `No vault secret named ${(this.missing ?? []).join(", ")} in this project. Available: ${
          available.length === 0
            ? "none (the user adds them with the .env button or in Account Vault)"
            : available.join(", ")
        }.`;
      }
      case "vault_unavailable":
        return "The vault could not be read.";
      case "cwd_not_found":
        return "`cwd` does not exist or is not a folder.";
      case "cwd_outside_workspace":
        return "`cwd` must be inside this thread's workspace.";
      case "run_failed":
        return "The command could not be started.";
    }
  }
}

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const unixNewlines = (text: string) => text.replace(/\r\n/g, "\n");

/** Replaces every occurrence of each value, longest first so a value inside another cannot survive. */
export const redactVaultValues = (
  text: string,
  secrets: ReadonlyArray<{ readonly name: string; readonly value: string }>,
): string => {
  if (secrets.length === 0) return text;
  const ordered = secrets.toSorted((left, right) => right.value.length - left.value.length);
  const names = new Map<string, string>();
  for (const { name, value } of ordered) {
    if (!names.has(unixNewlines(value))) names.set(unixNewlines(value), name);
  }
  // Output on Windows ends a line with \r\n whichever way the value was saved.
  const pattern = new RegExp(
    ordered
      .map(({ value }) => escapeRegExp(unixNewlines(value)).replace(/\n/g, "\\r?\\n"))
      .join("|"),
    "g",
  );
  return text.replace(
    pattern,
    (match) => `[redacted:${names.get(unixNewlines(match)) ?? "vault"}]`,
  );
};

export class VaultRunner extends Context.Service<
  VaultRunner,
  {
    readonly run: (input: {
      readonly threadId: ThreadId;
      readonly command: string;
      /** Environment variable name → vault secret name. */
      readonly env: Readonly<Record<string, string>>;
      readonly cwd?: string | undefined;
      readonly timeoutMs?: number | undefined;
    }) => Effect.Effect<OrchestratorMcpVaultRunResult, VaultRunError>;
  }
>()("ocean/vault/VaultRunner") {}

const make = Effect.gen(function* () {
  const vault = yield* Vault.Vault;
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const projects = yield* ProjectStore.ProjectStoreV2;
  const processes = yield* ProcessRunner.ProcessRunner;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const hostEnvironment = yield* HostProcess.Environment;
  const onWindows = yield* HostProcess.isWindows;

  // Resolved through links on both sides, so a link in the workspace cannot lead out of it.
  const resolveCwd = Effect.fn("VaultRunner.resolveCwd")(function* (
    root: string,
    cwd: string | undefined,
  ) {
    const notFound = () => new VaultRunError({ reason: "cwd_not_found" });
    const realRoot = yield* fileSystem.realPath(root).pipe(Effect.mapError(notFound));
    const resolved = yield* fileSystem
      .realPath(path.resolve(realRoot, cwd ?? "."))
      .pipe(Effect.mapError(notFound));
    if (!isWithinRoot(path, resolved, realRoot)) {
      return yield* new VaultRunError({ reason: "cwd_outside_workspace" });
    }
    const info = yield* fileSystem.stat(resolved).pipe(Effect.mapError(notFound));
    if (info.type !== "Directory") return yield* notFound();
    return resolved;
  });

  const run: VaultRunner["Service"]["run"] = Effect.fn("VaultRunner.run")(function* (input) {
    const shell = yield* threads
      .getThreadShell(input.threadId)
      .pipe(Effect.mapError((cause) => new VaultRunError({ reason: "thread_not_found", cause })));
    if (shell === null || shell.deletedAt !== null) {
      return yield* new VaultRunError({ reason: "thread_not_found" });
    }
    const project = yield* projects
      .get(shell.projectId)
      .pipe(Effect.mapError((cause) => new VaultRunError({ reason: "thread_not_found", cause })));
    if (Option.isNone(project)) return yield* new VaultRunError({ reason: "thread_not_found" });

    const wanted = [...new Set(Object.values(input.env))];
    const { values, missing, available } = yield* vault
      .read({ projectId: shell.projectId, names: wanted })
      .pipe(
        Effect.mapError((cause) =>
          cause.reason === "project_not_found"
            ? new VaultRunError({ reason: "thread_not_found", cause })
            : new VaultRunError({ reason: "vault_unavailable", cause }),
        ),
      );
    if (missing.length > 0) {
      return yield* new VaultRunError({ reason: "unknown_secret", missing, available });
    }

    const cwd = yield* resolveCwd(shell.worktreePath ?? project.value.workspaceRoot, input.cwd);
    const timeoutMs = input.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const result = yield* processes
      .run({
        command: onWindows ? windowsPowerShellPath(hostEnvironment) : "sh",
        args: onWindows
          ? ["-NoProfile", "-NonInteractive", "-Command", input.command]
          : ["-c", input.command],
        cwd,
        env: Object.fromEntries(
          Object.entries(input.env).map(([variable, name]) => [variable, values.get(name)]),
        ),
        timeout: timeoutMs,
        timeoutBehavior: "timedOutResult",
        maxOutputBytes: CAPTURE_BYTES,
        outputMode: "truncate",
      })
      .pipe(Effect.mapError((cause) => new VaultRunError({ reason: "run_failed", cause })));

    if (result.timedOut) {
      return {
        exitCode: null,
        stdout: "",
        stderr: `Timed out after ${timeoutMs} ms; its output was discarded.`,
        timedOut: true,
        truncated: false,
      };
    }
    const secrets = [...values].map(([name, value]) => ({ name, value }));
    // Redaction runs on the whole buffer, so a value split across reads still matches. A buffer
    // the process outgrew may end inside a value and a half value matches nothing, so it is
    // discarded rather than shown cut.
    const present = (text: string, outgrown: boolean) => {
      if (outgrown) return { text: OUTPUT_DISCARDED, cut: true };
      const redacted = redactVaultValues(text, secrets);
      return redacted.length > RESULT_MAX_CHARS
        ? { text: redacted.slice(0, RESULT_MAX_CHARS), cut: true }
        : { text: redacted, cut: false };
    };
    const stdout = present(result.stdout, result.stdoutTruncated);
    const stderr = present(result.stderr, result.stderrTruncated);
    return {
      exitCode: result.code,
      stdout: stdout.text,
      stderr: stderr.text,
      timedOut: false,
      truncated: stdout.cut || stderr.cut,
    };
  });

  return VaultRunner.of({ run });
});

export const layer = Layer.effect(VaultRunner, make);
