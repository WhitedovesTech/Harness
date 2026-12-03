#!/usr/bin/env node

import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

const __dirname = NodePath.dirname(NodeURL.fileURLToPath(import.meta.url));
const tauriRoot = NodePath.resolve(__dirname, "..");
const repoRoot = NodePath.resolve(tauriRoot, "../..");
const serverEntry = NodePath.join(repoRoot, "apps/server/dist/bin.mjs");
const manifestPath = NodePath.join(tauriRoot, "src-tauri/Cargo.toml");

const mode = process.argv[2] ?? "dev";

if (!NodeFS.existsSync(serverEntry)) {
  console.log("[ocean-tauri] Building @ocean/web and ocean server bundle first...");
  const buildResult = NodeChildProcess.spawnSync(
    "corepack",
    ["pnpm", "exec", "vp", "run", "--filter", "ocean", "build"],
    { cwd: repoRoot, stdio: "inherit", shell: true },
  );
  if (buildResult.status !== 0) {
    process.exit(buildResult.status ?? 1);
  }
}

const cargoArgs =
  mode === "build"
    ? ["build", "--release", "--manifest-path", manifestPath]
    : ["run", "--manifest-path", manifestPath];

const cargoResult = NodeChildProcess.spawnSync("cargo", cargoArgs, {
  cwd: tauriRoot,
  stdio: "inherit",
});

process.exit(cargoResult.status ?? 1);
