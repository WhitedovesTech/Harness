import * as HostProcess from "@ocean/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { expandHomePath } from "@ocean/provider-core/server/pathExpansion";
import { resolveCommandPath } from "@ocean/shared/shell";

export interface ResolvedObscuraBinary {
  readonly binaryPath: string;
  readonly source: "override" | "env" | "managed" | "path";
}

const isExistingFile = (
  fs: FileSystem.FileSystem,
  candidate: string,
): Effect.Effect<boolean> =>
  fs.stat(candidate).pipe(
    Effect.map((info) => info.type === "File"),
    Effect.orElseSucceed(() => false),
  );

export const resolveObscuraBinary = Effect.fn("ObscuraBrowser.resolveBinary")(function* (input: {
  readonly configuredPath?: string | undefined;
  readonly baseDir: string;
  readonly env?: NodeJS.ProcessEnv | undefined;
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const platform = yield* HostProcess.Platform;
  const homeDir = yield* HostProcess.HomeDirectory;
  const hostEnv = yield* HostProcess.Environment;
  const env = input.env ?? hostEnv;
  const exeName = platform === "win32" ? "obscura.exe" : "obscura";

  const override = expandHomePath(input.configuredPath?.trim() ?? "", homeDir);
  if (override) {
    const resolved = yield* resolveCommandPath(override, { env });
    if (resolved !== null) {
      return { binaryPath: path.resolve(resolved), source: "override" } as const;
    }
    if (yield* isExistingFile(fs, override)) {
      return { binaryPath: path.resolve(override), source: "override" } as const;
    }
  }

  const envOverride = expandHomePath(env.OCEAN_OBSCURA_BIN?.trim() ?? "", homeDir);
  if (envOverride) {
    const resolved = yield* resolveCommandPath(envOverride, { env });
    if (resolved !== null) {
      return { binaryPath: path.resolve(resolved), source: "env" } as const;
    }
    if (yield* isExistingFile(fs, envOverride)) {
      return { binaryPath: path.resolve(envOverride), source: "env" } as const;
    }
  }

  const managedCandidates = [
    path.join(input.baseDir, "tools", "obscura", exeName),
    path.join(homeDir, ".ocean", "tools", "obscura", exeName),
  ];
  for (const candidate of managedCandidates) {
    if (yield* isExistingFile(fs, candidate)) {
      return { binaryPath: path.resolve(candidate), source: "managed" } as const;
    }
  }

  const fromPath = yield* resolveCommandPath(exeName, { env });
  if (fromPath !== null) {
    return { binaryPath: path.resolve(fromPath), source: "path" } as const;
  }

  const cargoCandidate = path.join(homeDir, ".cargo", "bin", exeName);
  if (yield* isExistingFile(fs, cargoCandidate)) {
    return { binaryPath: path.resolve(cargoCandidate), source: "path" } as const;
  }

  return null;
});
