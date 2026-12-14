#!/usr/bin/env node

import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

import { minisignKeyId } from "./minisign.mjs";
import { DEFAULT_NODE_VERSION, stageServer } from "./stage-server.mjs";

const __dirname = NodePath.dirname(NodeURL.fileURLToPath(import.meta.url));
const tauriRoot = NodePath.resolve(__dirname, "..");
const srcTauriDir = NodePath.join(tauriRoot, "src-tauri");
const repoRoot = NodePath.resolve(tauriRoot, "../..");

const DEFAULT_REPO = "WhitedovesTech/Release_Harness";
const DEFAULT_KEY_FILE = NodePath.join(NodeOS.homedir(), ".tauri", "ocean-updater.key");
const DEFAULT_TARGET_DIR = NodePath.join(tauriRoot, ".release-target");
const SEMVER_PATTERN = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/u;

function assertValidVersion(version) {
  if (!version || !SEMVER_PATTERN.test(version)) {
    throw new Error(
      `Invalid or missing version "${version ?? ""}". Expected semver like 0.1.1 or 0.1.1-beta.1.`,
    );
  }
}

function assertSafeTargetDir(targetDir) {
  const defaultLiveTarget = NodePath.resolve(srcTauriDir, "target");
  const resolved = NodePath.resolve(targetDir);
  if (resolved.toLowerCase() === defaultLiveTarget.toLowerCase()) {
    throw new Error(
      `Refusing to build into ${resolved}; use a separate --target-dir so a running Ocean binary is not overwritten.`,
    );
  }
}

async function bumpVersions(version) {
  const tauriConfPath = NodePath.join(srcTauriDir, "tauri.conf.json");
  const tauriConf = JSON.parse(await NodeFSP.readFile(tauriConfPath, "utf8"));
  tauriConf.version = version;
  await NodeFSP.writeFile(tauriConfPath, `${JSON.stringify(tauriConf, null, 2)}\n`, "utf8");

  const tauriPkgPath = NodePath.join(tauriRoot, "package.json");
  const tauriPkg = JSON.parse(await NodeFSP.readFile(tauriPkgPath, "utf8"));
  tauriPkg.version = version;
  await NodeFSP.writeFile(tauriPkgPath, `${JSON.stringify(tauriPkg, null, 2)}\n`, "utf8");

  const cargoTomlPath = NodePath.join(srcTauriDir, "Cargo.toml");
  const cargoToml = await NodeFSP.readFile(cargoTomlPath, "utf8");
  const updatedCargoToml = cargoToml.replace(
    /(\[package\][\s\S]*?^version\s*=\s*")([^"]+)(")/m,
    `$1${version}$3`,
  );
  if (updatedCargoToml === cargoToml && !cargoToml.includes(`version = "${version}"`)) {
    throw new Error(`Could not locate [package] version in ${cargoTomlPath}.`);
  }
  await NodeFSP.writeFile(cargoTomlPath, updatedCargoToml, "utf8");

  console.log(`[release] Set version ${version} in tauri.conf.json, Cargo.toml, and package.json.`);
}

async function findNsisArtifacts(nsisDir, version) {
  const entries = await NodeFSP.readdir(nsisDir).catch(() => []);
  const preferredExe = `Ocean_${version}_x64-setup.exe`;
  const exeName = entries.includes(preferredExe)
    ? preferredExe
    : entries.find((name) => name.endsWith("-setup.exe"));
  if (!exeName) {
    throw new Error(`No NSIS installer (*-setup.exe) found in ${nsisDir}.`);
  }
  const sigName = `${exeName}.sig`;
  if (!entries.includes(sigName)) {
    throw new Error(
      `Expected updater signature ${sigName} in ${nsisDir}. Verify bundle.createUpdaterArtifacts is enabled and TAURI_SIGNING_PRIVATE_KEY was loaded.`,
    );
  }
  return {
    exeName,
    sigName,
    exePath: NodePath.join(nsisDir, exeName),
    sigPath: NodePath.join(nsisDir, sigName),
  };
}

function parseArgs(argv) {
  const args = {
    repo: DEFAULT_REPO,
    keyFile: DEFAULT_KEY_FILE,
    targetDir: DEFAULT_TARGET_DIR,
    nodeVersion: DEFAULT_NODE_VERSION,
    skipStage: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === "--version") {
      args.version = argv[++i];
    } else if (token === "--notes") {
      args.notes = argv[++i];
    } else if (token === "--notes-file") {
      args.notesFile = argv[++i];
    } else if (token === "--key-file") {
      args.keyFile = argv[++i];
    } else if (token === "--manifest-key-file") {
      args.manifestKeyFile = argv[++i];
    } else if (token === "--target-dir") {
      args.targetDir = argv[++i];
    } else if (token === "--repo") {
      args.repo = argv[++i];
    } else if (token === "--node-version") {
      args.nodeVersion = argv[++i];
    } else if (token === "--skip-stage") {
      args.skipStage = true;
    } else if (token === "-h" || token === "--help") {
      console.log(
        [
          "Usage: node apps/tauri/scripts/release.mjs <version> [options]",
          "",
          "Options:",
          "  --version <X.Y.Z>        Release version (can also be passed positionally)",
          "  --notes <text>           Release notes written to latest.json",
          "  --notes-file <path>      Read release notes from a file",
          `  --key-file <path>        Tauri updater private key (default: ${DEFAULT_KEY_FILE})`,
          "  --manifest-key-file <path>  Key for server/integrity.json; must match the pubkey in",
          "                           tauri.conf.json (default: --key-file). Its password is read",
          "                           from OCEAN_MANIFEST_KEY_PASSWORD, else TAURI_SIGNING_PRIVATE_KEY_PASSWORD.",
          `  --target-dir <path>      Isolated Cargo target dir (default: ${DEFAULT_TARGET_DIR})`,
          `  --repo <owner/repo>      GitHub repo for asset URLs (default: ${DEFAULT_REPO})`,
          `  --node-version <ver>     Bundled Node.js LTS version (default: ${DEFAULT_NODE_VERSION})`,
          "  --skip-stage             Reuse already-staged src-tauri/resources",
        ].join("\n"),
      );
      process.exit(0);
    } else if (!token.startsWith("-") && !args.version) {
      args.version = token;
    } else {
      throw new Error(`Unknown argument: ${token}`);
    }
  }
  return args;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  assertValidVersion(args.version);

  const keyFile = NodePath.resolve(args.keyFile);
  const manifestKeyFile = NodePath.resolve(args.manifestKeyFile ?? args.keyFile);
  const targetDir = NodePath.resolve(args.targetDir);
  assertSafeTargetDir(targetDir);

  for (const file of new Set([keyFile, manifestKeyFile])) {
    if (!NodeFS.existsSync(file)) {
      throw new Error(
        `Updater signing private key not found at ${file}. Generate it with \`cargo tauri signer generate --write-keys "${file}"\`.`,
      );
    }
  }

  let notes = args.notes ?? `Ocean v${args.version}`;
  if (args.notesFile) {
    notes = (await NodeFSP.readFile(NodePath.resolve(args.notesFile), "utf8")).trim();
  }

  await bumpVersions(args.version);

  if (!args.skipStage) {
    await stageServer({
      appVersion: args.version,
      release: true,
      nodeVersion: args.nodeVersion,
    });
  } else {
    throw new Error("--skip-stage requires signed manifest verification and is not supported yet.");
  }

  const resources = NodePath.join(srcTauriDir, "resources");
  for (const [path, kind] of [
    ["node/node.exe", "file"],
    ["server/dist/bin.mjs", "file"],
    ["server/dist/client/index.html", "file"],
    ["server/node_modules", "directory"],
  ]) {
    const fullPath = NodePath.join(resources, path);
    const stat = await NodeFSP.stat(fullPath).catch(() => null);
    if (!stat || (kind === "file" ? !stat.isFile() || stat.size === 0 : !stat.isDirectory())) {
      throw new Error(`Missing or invalid staged resource: ${fullPath}`);
    }
  }
  const nodeCheck = NodeChildProcess.spawnSync(NodePath.join(resources, "node/node.exe"), [
    "--version",
  ]);
  if (nodeCheck.error || nodeCheck.status !== 0)
    throw new Error("Staged node.exe failed --version");

  // Read private keys at build time without ever logging their contents.
  const signingPrivateKey = (await NodeFSP.readFile(keyFile, "utf8")).trim();
  if (!signingPrivateKey) {
    throw new Error(`Updater signing private key file is empty: ${keyFile}`);
  }
  const manifestPrivateKey = (await NodeFSP.readFile(manifestKeyFile, "utf8")).trim();
  if (!manifestPrivateKey) {
    throw new Error(`Manifest signing private key file is empty: ${manifestKeyFile}`);
  }

  // NTREA: The manifest is verified with the pubkey embedded in tauri.conf.json, not the updater key.
  const manifestKeyPassword =
    process.env.OCEAN_MANIFEST_KEY_PASSWORD ?? process.env.TAURI_SIGNING_PRIVATE_KEY_PASSWORD ?? "";
  const signResult = NodeChildProcess.spawnSync(
    "cargo",
    [
      "tauri",
      "signer",
      "sign",
      "--app-version",
      args.version,
      NodePath.join(resources, "server/integrity.json"),
    ],
    {
      cwd: tauriRoot,
      stdio: "inherit",
      env: {
        ...process.env,
        TAURI_SIGNING_PRIVATE_KEY: manifestPrivateKey,
        TAURI_SIGNING_PRIVATE_KEY_PASSWORD: manifestKeyPassword,
      },
    },
  );
  if (signResult.error || signResult.status !== 0) throw new Error("Manifest signing failed.");

  // NTREA: Refuse a build whose manifest key is not the key the shell embeds, since the shell would reject it.
  const manifestSignature = await NodeFSP.readFile(
    NodePath.join(resources, "server/integrity.json.sig"),
    "utf8",
  );
  const tauriConf = JSON.parse(
    await NodeFSP.readFile(NodePath.join(srcTauriDir, "tauri.conf.json"), "utf8"),
  );
  const embeddedKeyId = minisignKeyId(tauriConf.plugins.updater.pubkey, "Ed", 42);
  const manifestKeyId = minisignKeyId(manifestSignature, "ED", 74);
  if (manifestKeyId !== embeddedKeyId) {
    throw new Error(
      `The manifest is signed with key ${manifestKeyId}, but tauri.conf.json embeds key ${embeddedKeyId}. ` +
        "Installed clients would refuse this build. Sign the manifest with the embedded key " +
        "(--manifest-key-file), or update tauri.conf.json first.",
    );
  }

  console.log(`[release] Running cargo tauri build into isolated target dir ${targetDir}...`);
  const buildResult = NodeChildProcess.spawnSync("cargo", ["tauri", "build", "--bundles", "nsis"], {
    cwd: tauriRoot,
    stdio: "inherit",
    env: {
      ...process.env,
      CARGO_TARGET_DIR: targetDir,
      TAURI_SIGNING_PRIVATE_KEY: signingPrivateKey,
      TAURI_SIGNING_PRIVATE_KEY_PASSWORD: process.env.TAURI_SIGNING_PRIVATE_KEY_PASSWORD ?? "",
    },
  });
  if (buildResult.error) {
    throw new Error(`Failed to spawn cargo tauri build: ${buildResult.error.message}`);
  }
  if (buildResult.status !== 0) {
    throw new Error(`cargo tauri build exited with status ${buildResult.status ?? "unknown"}.`);
  }

  const nsisDir = NodePath.join(targetDir, "release/bundle/nsis");
  const { exeName, sigName, exePath, sigPath } = await findNsisArtifacts(nsisDir, args.version);

  const releaseOutDir = NodePath.join(repoRoot, "releases", `v${args.version}`);
  await NodeFSP.mkdir(releaseOutDir, { recursive: true });

  const destExe = NodePath.join(releaseOutDir, exeName);
  const destSig = NodePath.join(releaseOutDir, sigName);
  await NodeFSP.copyFile(exePath, destExe);
  await NodeFSP.copyFile(sigPath, destSig);

  const signature = (await NodeFSP.readFile(destSig, "utf8")).trim();
  const downloadUrl = `https://github.com/${args.repo}/releases/download/v${args.version}/${encodeURIComponent(exeName)}`;
  const latestJson = {
    version: args.version,
    notes,
    pub_date: new Date().toISOString(),
    platforms: {
      "windows-x86_64": {
        signature,
        url: downloadUrl,
      },
    },
  };

  const latestJsonPath = NodePath.join(releaseOutDir, "latest.json");
  await NodeFSP.writeFile(latestJsonPath, `${JSON.stringify(latestJson, null, 2)}\n`, "utf8");

  console.log(
    [
      `[release] Release artifacts ready in ${releaseOutDir}:`,
      `  - ${exeName}`,
      `  - ${sigName}`,
      `  - latest.json`,
      `Upload all three assets to GitHub Release v${args.version} on ${args.repo}.`,
    ].join("\n"),
  );
}

main().catch((err) => {
  console.error(`[release] ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
