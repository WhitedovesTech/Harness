#!/usr/bin/env node

import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodeModule from "node:module";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

import { selectCliRuntimeExternalDependencies } from "../../../scripts/lib/cli-external-packages.ts";
import { resolveCatalogDependencies } from "../../../scripts/lib/resolve-catalog.ts";

const __dirname = NodePath.dirname(NodeURL.fileURLToPath(import.meta.url));
const tauriRoot = NodePath.resolve(__dirname, "..");
const repoRoot = NodePath.resolve(tauriRoot, "../..");
const defaultOutDir = NodePath.join(tauriRoot, "src-tauri/resources");
const defaultCacheDir = NodePath.join(tauriRoot, ".cache/node");

// NTREA: A shipped script or stylesheet may not point at a source map, at a line start or as
// trailing code on its last line. A mid-file string literal is not a directive.
const SOURCE_MAP_SCANNED_FILE = /\.(?:js|mjs|cjs|css)$/;
const SOURCE_MAP_DIRECTIVE = /\/[/*][#@][ \t]*sourceMappingURL=/;
const SOURCE_MAP_LINE_START = /^[ \t]*\/[/*][#@][ \t]*sourceMappingURL=/m;
export function hasSourceMapReference(fileName, text) {
  if (!SOURCE_MAP_SCANNED_FILE.test(fileName)) return false;
  if (SOURCE_MAP_LINE_START.test(text)) return true;
  const lastLine = text.split(/\r?\n/).findLast((line) => line.trim() !== "") ?? "";
  return SOURCE_MAP_DIRECTIVE.test(lastLine);
}

export const DEFAULT_NODE_VERSION = "24.23.0";
const PINNED_NODE_SHA256 = {
  "node-v24.23.0-win-x64.zip": "7f8cb5585b380e593928948c25f94dedea987f5f5a8d51fbbf3b2a1511cc8772",
};

const serverRequire = NodeModule.createRequire(
  NodeURL.pathToFileURL(NodePath.join(repoRoot, "apps/server/package.json")),
);
const YAML = serverRequire("yaml");

function resolveVpCommand() {
  const localScript = NodePath.join(repoRoot, "node_modules/vite-plus/bin/vp");
  if (NodeFS.existsSync(localScript)) {
    return { command: process.execPath, prefixArgs: [localScript], shell: false };
  }
  return {
    command: "corepack",
    prefixArgs: ["pnpm", "exec", "vp"],
    // oxlint-disable-next-line ocean/no-global-process-runtime -- standalone build script, not Effect code
    shell: process.platform === "win32",
  };
}

function runSyncChecked(command, args, options = {}) {
  const result = NodeChildProcess.spawnSync(command, args, {
    stdio: "inherit",
    shell: false,
    ...options,
  });
  if (result.error) {
    throw new Error(`Failed to spawn ${command}: ${result.error.message}`);
  }
  if (result.status !== 0) {
    throw new Error(
      `Command failed (exit ${result.status ?? "unknown"}): ${command} ${args.join(" ")}`,
    );
  }
}

function assertSafeOutDir(outDir) {
  const resolved = NodePath.resolve(outDir);
  const forbidden = [
    NodePath.resolve(repoRoot, "apps/server/dist"),
    NodePath.resolve(repoRoot, "apps/web/dist"),
  ];
  for (const dir of forbidden) {
    const relA = NodePath.relative(dir, resolved);
    const relB = NodePath.relative(resolved, dir);
    const overlaps =
      resolved.toLowerCase() === dir.toLowerCase() ||
      (!relA.startsWith("..") && !NodePath.isAbsolute(relA)) ||
      (!relB.startsWith("..") && !NodePath.isAbsolute(relB));
    if (overlaps) {
      throw new Error(
        `Refusing to stage into ${resolved} because it overlaps live build output ${dir}.`,
      );
    }
  }
}

async function sha256File(filePath) {
  const hash = NodeCrypto.createHash("sha256");
  const stream = NodeFS.createReadStream(filePath);
  for await (const chunk of stream) {
    hash.update(chunk);
  }
  return hash.digest("hex");
}

async function writeIntegrityManifest(outDir, appVersion) {
  const files = [];
  const seen = new Set();
  async function visit(relative) {
    const fullPath = NodePath.join(outDir, ...relative.split("/"));
    const stat = await NodeFSP.lstat(fullPath);
    if (stat.isSymbolicLink()) throw new Error(`Link in staged resources: ${relative}`);
    if (stat.isDirectory()) {
      for (const name of await NodeFSP.readdir(fullPath)) await visit(`${relative}/${name}`);
    } else if (stat.isFile()) {
      const folded = relative.toLowerCase();
      if (seen.has(folded)) throw new Error(`Case collision in staged resources: ${relative}`);
      seen.add(folded);
      files.push({ path: relative, sha256: await sha256File(fullPath) });
    } else throw new Error(`Non-regular staged resource: ${relative}`);
  }
  await visit("server/dist");
  await visit("node/node.exe");
  files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  await NodeFSP.writeFile(
    NodePath.join(outDir, "server/integrity.json"),
    `${JSON.stringify({ schemaVersion: 1, appVersion, files }, null, 2)}\n`,
  );
}

async function downloadToFile(url, destPath) {
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`Download failed (${response.status} ${response.statusText}): ${url}`);
  }
  const bytes = Buffer.from(await response.arrayBuffer());
  await NodeFSP.mkdir(NodePath.dirname(destPath), { recursive: true });
  const tmpPath = `${destPath}.tmp-${process.pid}`;
  await NodeFSP.writeFile(tmpPath, bytes);
  await NodeFSP.rename(tmpPath, destPath);
}

function parseSha256Sums(text, fileName) {
  for (const rawLine of text.split(/\r?\n/u)) {
    const line = rawLine.trim();
    if (!line) continue;
    const match = /^([0-9a-fA-F]{64})\s+\*?(.+)$/u.exec(line);
    if (match && match[2].trim() === fileName) {
      return match[1].toLowerCase();
    }
  }
  return undefined;
}

async function removeMatchingFiles(rootDir, predicate) {
  const entries = await NodeFSP.readdir(rootDir, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    const fullPath = NodePath.join(rootDir, entry.name);
    if (entry.isDirectory()) {
      await removeMatchingFiles(fullPath, predicate);
    } else if (predicate(entry.name, fullPath)) {
      await NodeFSP.rm(fullPath, { force: true });
    }
  }
}

async function removeNestedBinDirs(rootDir) {
  const entries = await NodeFSP.readdir(rootDir, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    const fullPath = NodePath.join(rootDir, entry.name);
    if (entry.name === ".bin") {
      await NodeFSP.rm(fullPath, { recursive: true, force: true });
      continue;
    }
    if (entry.isDirectory()) {
      await removeNestedBinDirs(fullPath);
    }
  }
}

async function dirSizeBytes(targetPath) {
  const stat = await NodeFSP.lstat(targetPath).catch(() => undefined);
  if (!stat) return 0;
  if (!stat.isDirectory()) return stat.size;
  let total = 0;
  const entries = await NodeFSP.readdir(targetPath, { withFileTypes: true });
  for (const entry of entries) {
    total += await dirSizeBytes(NodePath.join(targetPath, entry.name));
  }
  return total;
}

function formatMb(bytes) {
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function windowsSystemTar() {
  const systemRoot = process.env.SystemRoot || "C:\\Windows";
  const tarExe = NodePath.join(systemRoot, "System32", "tar.exe");
  if (NodeFS.existsSync(tarExe)) {
    return tarExe;
  }
  return "tar";
}

async function stageNodeBinary({ outDir, nodeVersion, cacheDir }) {
  const archiveName = `node-v${nodeVersion}-win-x64.zip`;
  const baseUrl = `https://nodejs.org/dist/v${nodeVersion}`;
  const zipUrl = `${baseUrl}/${archiveName}`;
  const sumsUrl = `${baseUrl}/SHASUMS256.txt`;

  await NodeFSP.mkdir(cacheDir, { recursive: true });
  const cachedZip = NodePath.join(cacheDir, archiveName);
  const cachedSums = NodePath.join(cacheDir, `SHASUMS256-v${nodeVersion}.txt`);

  let sumsText;
  if (NodeFS.existsSync(cachedSums)) {
    sumsText = await NodeFSP.readFile(cachedSums, "utf8");
  } else {
    console.log(`[stage-server] Downloading ${sumsUrl}...`);
    const response = await fetch(sumsUrl);
    if (!response.ok) {
      throw new Error(`Failed to download ${sumsUrl} (${response.status})`);
    }
    sumsText = await response.text();
    await NodeFSP.writeFile(cachedSums, sumsText, "utf8");
  }

  const expectedFromSums = parseSha256Sums(sumsText, archiveName);
  if (!expectedFromSums) {
    throw new Error(`Could not find ${archiveName} in SHASUMS256.txt for v${nodeVersion}.`);
  }

  const pinnedHash = PINNED_NODE_SHA256[archiveName];
  if (pinnedHash && pinnedHash !== expectedFromSums) {
    throw new Error(
      `SHASUMS256 mismatch against pinned hash for ${archiveName}: expected ${pinnedHash}, got ${expectedFromSums}.`,
    );
  }

  let needsDownload = !NodeFS.existsSync(cachedZip);
  if (!needsDownload) {
    const actualCached = await sha256File(cachedZip);
    if (actualCached !== expectedFromSums) {
      console.warn(`[stage-server] Cached ${archiveName} failed SHA256 check; re-downloading...`);
      needsDownload = true;
    } else {
      console.log(`[stage-server] Reusing verified cached ${archiveName}.`);
    }
  }

  if (needsDownload) {
    console.log(`[stage-server] Downloading ${zipUrl}...`);
    await downloadToFile(zipUrl, cachedZip);
    const actual = await sha256File(cachedZip);
    if (actual !== expectedFromSums) {
      await NodeFSP.rm(cachedZip, { force: true });
      throw new Error(
        `SHA256 verification failed for ${archiveName}: expected ${expectedFromSums}, got ${actual}.`,
      );
    }
    console.log(`[stage-server] Verified ${archiveName} SHA256 (${actual.slice(0, 12)}...).`);
  }

  const nodeOutDir = NodePath.join(outDir, "node");
  await NodeFSP.rm(nodeOutDir, { recursive: true, force: true });
  await NodeFSP.mkdir(nodeOutDir, { recursive: true });

  const innerNodePath = `node-v${nodeVersion}-win-x64/node.exe`;
  // oxlint-disable-next-line ocean/no-global-process-runtime -- standalone build script, not Effect code
  const tarCmd = process.platform === "win32" ? windowsSystemTar() : "tar";
  runSyncChecked(tarCmd, [
    "-xf",
    cachedZip,
    "--strip-components=1",
    "-C",
    nodeOutDir,
    innerNodePath,
  ]);

  const nodeExePath = NodePath.join(nodeOutDir, "node.exe");
  if (!NodeFS.existsSync(nodeExePath)) {
    throw new Error(`Extracted Node runtime missing at ${nodeExePath}.`);
  }
  return nodeExePath;
}

function getPatchedDependencyPackageName(patchKey) {
  const separator = patchKey.lastIndexOf("@");
  return separator > 0 ? patchKey.slice(0, separator) : patchKey;
}

async function stageRuntimeNodeModules({ serverStageDir, appVersion }) {
  const workspaceYamlRaw = await NodeFSP.readFile(
    NodePath.join(repoRoot, "pnpm-workspace.yaml"),
    "utf8",
  );
  const workspace = YAML.parse(workspaceYamlRaw) ?? {};
  const catalog = workspace.catalog ?? {};

  const rootPackageJson = JSON.parse(
    await NodeFSP.readFile(NodePath.join(repoRoot, "package.json"), "utf8"),
  );
  const serverPackageJson = JSON.parse(
    await NodeFSP.readFile(NodePath.join(repoRoot, "apps/server/package.json"), "utf8"),
  );

  const serverDependencies = resolveCatalogDependencies(
    serverPackageJson.dependencies ?? {},
    catalog,
    "apps/server",
  );
  const fffVersion = serverDependencies["@ff-labs/fff-node"];
  if (!fffVersion) {
    throw new Error("apps/server/package.json is missing @ff-labs/fff-node.");
  }

  const dependencies = {
    ...selectCliRuntimeExternalDependencies(serverDependencies),
    "@ff-labs/fff-bin-win32-x64": fffVersion,
  };

  const patchedDependencies = Object.fromEntries(
    Object.entries(workspace.patchedDependencies ?? {}).filter(([patchKey]) =>
      Object.hasOwn(dependencies, getPatchedDependencyPackageName(patchKey)),
    ),
  );

  const overrides = resolveCatalogDependencies(workspace.overrides ?? {}, catalog, "apps/server");

  const depsStageDir = NodePath.join(serverStageDir, ".deps-stage");
  await NodeFSP.rm(depsStageDir, { recursive: true, force: true });
  await NodeFSP.mkdir(depsStageDir, { recursive: true });

  await NodeFSP.writeFile(
    NodePath.join(depsStageDir, "package.json"),
    `${JSON.stringify(
      {
        name: "ocean-tauri-server-runtime",
        version: appVersion,
        private: true,
        packageManager: rootPackageJson.packageManager,
        dependencies,
      },
      null,
      2,
    )}\n`,
    "utf8",
  );

  const stageWorkspace = {
    supportedArchitectures: {
      os: ["win32"],
      cpu: ["x64"],
    },
    nodeLinker: "hoisted",
    ...(workspace.allowBuilds ? { allowBuilds: workspace.allowBuilds } : {}),
    ...(Object.keys(patchedDependencies).length > 0 ? { patchedDependencies } : {}),
    ...(Object.keys(overrides).length > 0 ? { overrides } : {}),
    ...(workspace.minimumReleaseAgeExclude
      ? { minimumReleaseAgeExclude: workspace.minimumReleaseAgeExclude }
      : {}),
  };

  await NodeFSP.writeFile(
    NodePath.join(depsStageDir, "pnpm-workspace.yaml"),
    YAML.stringify(stageWorkspace),
    "utf8",
  );

  if (Object.keys(patchedDependencies).length > 0) {
    await NodeFSP.cp(NodePath.join(repoRoot, "patches"), NodePath.join(depsStageDir, "patches"), {
      recursive: true,
    });
  }

  const vp = resolveVpCommand();
  console.log("[stage-server] Installing Windows x64 runtime node_modules...");
  runSyncChecked(vp.command, [...vp.prefixArgs, "install", "--prod"], {
    cwd: depsStageDir,
    shell: vp.shell,
  });

  const stagedNodeModules = NodePath.join(depsStageDir, "node_modules");
  const prebuildsDir = NodePath.join(stagedNodeModules, "node-pty/prebuilds");
  const prebuildEntries = await NodeFSP.readdir(prebuildsDir).catch(() => []);
  for (const entry of prebuildEntries) {
    if (entry !== "win32-x64") {
      await NodeFSP.rm(NodePath.join(prebuildsDir, entry), { recursive: true, force: true });
    }
  }

  for (const prune of [".pnpm", ".modules.yaml", ".pnpm-workspace-state-v1.json", ".bin"]) {
    await NodeFSP.rm(NodePath.join(stagedNodeModules, prune), { recursive: true, force: true });
  }
  await removeNestedBinDirs(stagedNodeModules);

  const finalNodeModules = NodePath.join(serverStageDir, "node_modules");
  await NodeFSP.rm(finalNodeModules, { recursive: true, force: true });
  await NodeFSP.rename(stagedNodeModules, finalNodeModules);
  await NodeFSP.rm(depsStageDir, { recursive: true, force: true });
  return finalNodeModules;
}

export async function stageServer(options = {}) {
  const tauriConf = JSON.parse(
    await NodeFSP.readFile(NodePath.join(tauriRoot, "src-tauri/tauri.conf.json"), "utf8"),
  );
  const outDir = NodePath.resolve(options.outDir ?? defaultOutDir);
  const nodeVersion = options.nodeVersion ?? DEFAULT_NODE_VERSION;
  const appVersion = options.appVersion ?? tauriConf.version;
  const cacheDir = NodePath.resolve(options.cacheDir ?? defaultCacheDir);
  const skipNode = Boolean(options.skipNode);

  assertSafeOutDir(outDir);

  const serverStageDir = NodePath.join(outDir, "server");
  const serverDistDir = NodePath.join(serverStageDir, "dist");
  const webClientDir = NodePath.join(serverDistDir, "client");
  const skillsDestDir = NodePath.join(serverDistDir, "skills");

  await NodeFSP.mkdir(outDir, { recursive: true });
  await NodeFSP.rm(serverStageDir, { recursive: true, force: true });
  await NodeFSP.mkdir(serverDistDir, { recursive: true });

  const vp = resolveVpCommand();
  const buildEnv = {
    ...process.env,
    APP_VERSION: appVersion,
    ...(options.release ? { OCEAN_TAURI_RELEASE: "1" } : {}),
  };

  console.log(`[stage-server] Building server bundle into ${serverDistDir}...`);
  runSyncChecked(vp.command, [...vp.prefixArgs, "pack", "--out-dir", serverDistDir], {
    cwd: NodePath.join(repoRoot, "apps/server"),
    env: buildEnv,
    shell: vp.shell,
  });
  await removeMatchingFiles(serverDistDir, (name) => name.endsWith(".map"));

  if (!NodeFS.existsSync(NodePath.join(serverDistDir, "bin.mjs"))) {
    throw new Error(`Expected built server entry at ${NodePath.join(serverDistDir, "bin.mjs")}`);
  }

  // The server resolves dist/resource-monitor/<platform>-<arch>/; without it Usage > System stays empty.
  // This bundle targets win-x64 only, like the Node runtime above.
  const monitorName = "ocean-resource-monitor.exe";
  const monitorCrate = NodePath.join(repoRoot, "native/resource-monitor");
  console.log("[stage-server] Building the native resource monitor...");
  runSyncChecked("cargo", ["build", "--release", "--locked"], { cwd: monitorCrate });
  const monitorDest = NodePath.join(serverDistDir, "resource-monitor", "win32-x64");
  await NodeFSP.mkdir(monitorDest, { recursive: true });
  await NodeFSP.copyFile(
    NodePath.join(monitorCrate, "target/release", monitorName),
    NodePath.join(monitorDest, monitorName),
  );

  if (!NodeFS.existsSync(skillsDestDir)) {
    console.log(`[stage-server] Copying skills/ into ${skillsDestDir}...`);
    await NodeFSP.cp(NodePath.join(repoRoot, "skills"), skillsDestDir, {
      recursive: true,
      preserveTimestamps: true,
    });
  }

  console.log(`[stage-server] Building web client into ${webClientDir}...`);
  runSyncChecked(
    vp.command,
    [...vp.prefixArgs, "build", "--outDir", webClientDir, "--emptyOutDir"],
    {
      cwd: NodePath.join(repoRoot, "apps/web"),
      env: {
        ...buildEnv,
        OCEAN_WEB_SOURCEMAP: "0",
      },
      shell: vp.shell,
    },
  );
  await removeMatchingFiles(webClientDir, (name) => name.endsWith(".map"));

  if (!NodeFS.existsSync(NodePath.join(webClientDir, "index.html"))) {
    throw new Error(`Expected built web client at ${NodePath.join(webClientDir, "index.html")}`);
  }

  // NTREA: Reject source maps and references in shipping resources.
  if (options.release) {
    const check = async (dir) => {
      for (const entry of await NodeFSP.readdir(dir, { withFileTypes: true })) {
        const path = NodePath.join(dir, entry.name);
        if (entry.isDirectory()) await check(path);
        else if (entry.isFile()) {
          if (entry.name.endsWith(".map")) throw new Error(`Source map in release: ${path}`);
          if (
            SOURCE_MAP_SCANNED_FILE.test(entry.name) &&
            hasSourceMapReference(entry.name, await NodeFSP.readFile(path, "utf8"))
          ) {
            throw new Error(`Source map reference in release: ${path}`);
          }
        }
      }
    };
    await check(serverDistDir);
  }

  await stageRuntimeNodeModules({ serverStageDir, appVersion });

  let nodeExePath;
  if (!skipNode) {
    nodeExePath = await stageNodeBinary({ outDir, nodeVersion, cacheDir });
  }

  if (options.release) await writeIntegrityManifest(outDir, appVersion);

  const distBytes = await dirSizeBytes(serverDistDir);
  const nodeModulesBytes = await dirSizeBytes(NodePath.join(serverStageDir, "node_modules"));
  const nodeBytes = nodeExePath ? await dirSizeBytes(NodePath.join(outDir, "node")) : 0;
  const totalBytes = distBytes + nodeModulesBytes + nodeBytes;

  console.log(
    [
      `[stage-server] Staged Ocean v${appVersion} into ${outDir}:`,
      `  server/dist (incl. client + skills): ${formatMb(distBytes)}`,
      `  server/node_modules (win32-x64):     ${formatMb(nodeModulesBytes)}`,
      ...(nodeExePath
        ? [`  node/node.exe (v${nodeVersion}):          ${formatMb(nodeBytes)}`]
        : []),
      `  total:                               ${formatMb(totalBytes)}`,
    ].join("\n"),
  );

  return {
    outDir,
    serverDistDir,
    nodeExePath,
    sizes: { distBytes, nodeModulesBytes, nodeBytes, totalBytes },
  };
}

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === "--out-dir") {
      args.outDir = argv[++i];
    } else if (token === "--node-version") {
      args.nodeVersion = argv[++i];
    } else if (token === "--app-version") {
      args.appVersion = argv[++i];
    } else if (token === "--cache-dir") {
      args.cacheDir = argv[++i];
    } else if (token === "--skip-node") {
      args.skipNode = true;
    } else if (token === "-h" || token === "--help") {
      console.log(
        "Usage: node apps/tauri/scripts/stage-server.mjs [--out-dir <dir>] [--node-version <ver>] [--app-version <ver>] [--cache-dir <dir>] [--skip-node]",
      );
      process.exit(0);
    } else {
      throw new Error(`Unknown argument: ${token}`);
    }
  }
  return args;
}

if (NodePath.resolve(process.argv[1] ?? "") === NodeURL.fileURLToPath(import.meta.url)) {
  stageServer(parseArgs(process.argv.slice(2))).catch((err) => {
    console.error(`[stage-server] ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  });
}
