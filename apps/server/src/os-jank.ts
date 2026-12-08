import * as HostProcess from "@ocean/shared/HostProcess";
import {
  appendKnownCliDirsToPath,
  buildEnvironmentCaptureCommand,
  extractEnvironmentValues,
  listLoginShellCandidates,
  mergePathEntries,
  mergePathValues,
  readEnvironmentFromLoginShell,
  readPathFromLaunchctl,
  resolveWindowsEnvironment,
  setWindowsPath,
  WindowsShellEnvironment,
} from "@ocean/shared/shell";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- the shared login shell probe runs synchronously through execFileSync.
import * as NodeChildProcess from "node:child_process";
import * as NodeOS from "node:os";

function logPathHydrationWarning(message: string, error?: unknown): void {
  process.stderr.write(
    `[server] ${message} ${error instanceof Error ? error.message : (error ?? "")}\n`,
  );
}

// __MISE_DIFF is mise's record of the PATH entries it added. It must travel
// with the shell's PATH, or `mise x` can rebuild PATH behind a same-named
// wrapper (`exec mise x claude -- claude`) that then re-runs itself forever.
const LOGIN_SHELL_ENV_NAMES = [
  "PATH",
  "__MISE_DIFF",
  "FNM_MULTISHELL_PATH",
  "JAVA_HOME",
  "OCEAN_FEATURE_FLAGS",
] as const;
const LOGIN_SHELL_TIMEOUT = Duration.seconds(5);
const SLOW_LOGIN_SHELL_TIMEOUT_MS = 20_000;

function readSlowLoginShellEnvironment(shell: string): Partial<Record<string, string>> {
  return readEnvironmentFromLoginShell(shell, LOGIN_SHELL_ENV_NAMES, (file, args, options) =>
    NodeChildProcess.execFileSync(file, args, {
      ...options,
      timeout: SLOW_LOGIN_SHELL_TIMEOUT_MS,
    }),
  );
}

function applyLoginShellEnvironment(
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
  shellEnvironment: Partial<Record<string, string>>,
  fallbackPath?: string,
): void {
  const shellPath = shellEnvironment.PATH;
  // fnm gives every probe shell its own multishell folder; drop the last probe's on a re-read.
  const multishell = shellPath ? shellEnvironment.FNM_MULTISHELL_PATH : undefined;
  const staleMultishell = multishell ? env.FNM_MULTISHELL_PATH : undefined;
  // The probe inherits our PATH, so the stale folder is in the shell's PATH too.
  const withoutStale = (path: string | undefined) =>
    staleMultishell && staleMultishell !== multishell
      ? path
          ?.split(":")
          .filter((entry) => entry !== staleMultishell && !entry.startsWith(`${staleMultishell}/`))
          .join(":")
      : path;
  const mergedPath = mergePathEntries(
    withoutStale(shellPath ?? fallbackPath),
    withoutStale(env.PATH),
    platform,
  );
  if (mergedPath) {
    env.PATH = mergedPath;
  }
  if (shellPath && shellEnvironment.__MISE_DIFF) {
    env.__MISE_DIFF = shellEnvironment.__MISE_DIFF;
  }
  if (multishell) {
    env.FNM_MULTISHELL_PATH = multishell;
  }
  // Android SDK tools are Java programs. A keg-only JDK (Homebrew's openjdk)
  // is only reachable through the JAVA_HOME the shell profile sets.
  if (!env.JAVA_HOME && shellEnvironment.JAVA_HOME) {
    env.JAVA_HOME = shellEnvironment.JAVA_HOME;
  }
  // A headless server (systemd, launchd) reads no profile, yet flags belong where users export them.
  if (env.OCEAN_FEATURE_FLAGS === undefined && shellEnvironment.OCEAN_FEATURE_FLAGS) {
    env.OCEAN_FEATURE_FLAGS = shellEnvironment.OCEAN_FEATURE_FLAGS;
  }
}

function hydratePosixPath(env: NodeJS.ProcessEnv, platform: NodeJS.Platform): void {
  let shellEnvironment: Partial<Record<string, string>> = {};
  let waitedForSlowShell = false;
  for (const shell of listLoginShellCandidates(platform, env.SHELL)) {
    try {
      shellEnvironment = readEnvironmentFromLoginShell(shell, LOGIN_SHELL_ENV_NAMES);
    } catch (error) {
      logPathHydrationWarning(`Failed to read PATH from login shell ${shell}.`, error);
      // A profile can be slow only while the machine boots. Wait for it once,
      // here: providers copy this env when they are built, so a later read
      // would never reach them.
      if (!waitedForSlowShell && (error as NodeJS.ErrnoException | null)?.code === "ETIMEDOUT") {
        waitedForSlowShell = true;
        try {
          shellEnvironment = readSlowLoginShellEnvironment(shell);
        } catch (retryError) {
          logPathHydrationWarning(
            `Failed to read PATH from slow login shell ${shell}.`,
            retryError,
          );
        }
      }
    }

    if (shellEnvironment.PATH) break;
  }

  const launchctlPath =
    platform === "darwin" && !shellEnvironment.PATH ? readPathFromLaunchctl() : undefined;
  applyLoginShellEnvironment(env, platform, shellEnvironment, launchctlPath);
}

export function hydratePosixHome(
  env: NodeJS.ProcessEnv,
  resolveHomeDir = () => NodeOS.userInfo().homedir,
): void {
  if ((env.HOME?.trim() ?? "").length > 0) return;

  const homeDir = resolveHomeDir();
  if (homeDir.length > 0) {
    env.HOME = homeDir;
  }
}

export const fixPath = Effect.fn("fixPath")(function* (options?: {
  readonly shellEnvironmentPrepared?: boolean | undefined;
}): Effect.fn.Return<void, never, FileSystem.FileSystem | Path.Path> {
  const platform = yield* HostProcess.Platform;
  const env = yield* HostProcess.Environment;

  if (platform === "win32") {
    // Desktop already populated the child env; repeating PowerShell probes costs seconds,
    // but we still ensure known CLI install folders are reachable on PATH.
    if (options?.shellEnvironmentPrepared === true) {
      appendKnownCliDirsToPath(env, "win32");
      return;
    }
    yield* refreshWindowsPath(resolveWindowsEnvironment(env));
    return;
  }

  if (platform !== "darwin" && platform !== "linux") return;

  yield* Effect.sync(() => hydratePosixHome(env)).pipe(
    Effect.catchDefect((defect) =>
      Effect.sync(() => {
        logPathHydrationWarning("Failed to hydrate HOME from the user account.", defect);
      }),
    ),
  );
  if (options?.shellEnvironmentPrepared === true) {
    appendKnownCliDirsToPath(env, platform);
    return;
  }
  yield* Effect.sync(() => {
    hydratePosixPath(env, platform);
    appendKnownCliDirsToPath(env, platform);
  }).pipe(
    Effect.catchDefect((defect) =>
      Effect.sync(() => {
        logPathHydrationWarning("Failed to hydrate PATH from the user environment.", defect);
      }),
    ),
  );
});

const readLoginShellOutput = Effect.fn("readLoginShellOutput")(
  function* (shell: string) {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const child = yield* spawner.spawn(
      ChildProcess.make(
        shell,
        ["-ilc", buildEnvironmentCaptureCommand(shell, LOGIN_SHELL_ENV_NAMES)],
        {
          stdin: "ignore",
          stdout: "pipe",
          stderr: "ignore",
          // A profile that traps SIGTERM would otherwise hold the scope open
          // past the timeout while cleanup waits for the exit.
          forceKillAfter: "1 second",
        },
      ),
    );
    const [stdout, exitCode] = yield* Effect.all(
      [Stream.mkString(Stream.decodeText(child.stdout)), child.exitCode],
      { concurrency: 2 },
    );
    if (exitCode === 0) return stdout;
    yield* Effect.logWarning(
      `Login shell ${shell} exited with code ${exitCode} while reading PATH.`,
    );
    return "";
  },
  Effect.scoped,
  Effect.timeoutOption(LOGIN_SHELL_TIMEOUT),
);

// Runs even when the desktop prepared the environment: that capture was taken
// once at launch. Only the user's own shell counts; a fallback shell's PATH is
// not their environment. Failure leaves PATH alone.
export const refreshPathFromLoginShell = Effect.fn("refreshPathFromLoginShell")(function* () {
  const platform = yield* HostProcess.Platform;
  if (platform !== "darwin" && platform !== "linux") return;
  const env = yield* HostProcess.Environment;
  const [shell] = listLoginShellCandidates(platform, env.SHELL);
  if (!shell) return;

  const output = yield* readLoginShellOutput(shell).pipe(
    Effect.catchCause((cause) =>
      Effect.logWarning(`Failed to read PATH from login shell ${shell}.`, cause).pipe(
        Effect.as(Option.some("")),
      ),
    ),
  );
  if (Option.isNone(output)) {
    yield* Effect.logWarning(
      `Timed out reading PATH from login shell ${shell} after ${Duration.format(LOGIN_SHELL_TIMEOUT)}; PATH is unchanged.`,
    );
    return;
  }
  const shellEnvironment = extractEnvironmentValues(output.value, LOGIN_SHELL_ENV_NAMES);
  if (shellEnvironment.PATH) {
    applyLoginShellEnvironment(env, platform, shellEnvironment);
  } else {
    yield* Effect.logWarning(`Login shell ${shell} printed no PATH; PATH is unchanged.`);
  }
  appendKnownCliDirsToPath(env, platform);
});

// Installers write PATH to the registry, which the server's launch-time PATH never sees again.
// Returns whether PATH gained a directory.
export const refreshWindowsPath = Effect.fn("refreshWindowsPath")(function* <R = never>(
  hydrateEnvironment?: Effect.Effect<Partial<NodeJS.ProcessEnv>, never, R>,
) {
  if ((yield* HostProcess.Platform) !== "win32") return false;
  const env = yield* HostProcess.Environment;
  const currentPath = env.PATH ?? env.Path ?? env.path;
  if (hydrateEnvironment !== undefined) {
    const { PATH, ...environment } = yield* hydrateEnvironment.pipe(
      Effect.catchDefect((defect) =>
        Effect.sync(() => {
          logPathHydrationWarning("Failed to hydrate PATH from the user environment.", defect);
          return {} as Partial<NodeJS.ProcessEnv>;
        }),
      ),
    );
    for (const [key, value] of Object.entries(environment)) {
      if (value !== undefined) env[key] = value;
    }
    if (PATH === undefined) return false;
    setWindowsPath(env, PATH);
    return PATH !== currentPath;
  }
  const readEnvironment = yield* WindowsShellEnvironment;
  const { PATH: registryPath } = yield* readEnvironment(["PATH"], { loadProfile: false });
  const mergedPath = mergePathValues(currentPath, registryPath, "win32");
  let changed = false;
  if (mergedPath && mergedPath !== currentPath) {
    setWindowsPath(env, mergedPath);
    changed = true;
  }
  if (appendKnownCliDirsToPath(env, "win32")) {
    changed = true;
  }
  return changed;
});

export const expandHomePath = Effect.fn(function* (input: string) {
  const { join } = yield* Path.Path;
  const home = yield* HostProcess.HomeDirectory;
  if (input === "~") {
    return home;
  }
  if (input.startsWith("~/") || input.startsWith("~\\")) {
    return join(home, input.slice(2));
  }
  return input;
});

export const resolveBaseDir = Effect.fn(function* (raw: string | undefined) {
  const { join, resolve } = yield* Path.Path;
  if (!raw || raw.trim().length === 0) {
    return join(yield* HostProcess.HomeDirectory, ".ocean");
  }
  return resolve(yield* expandHomePath(raw.trim()));
});
