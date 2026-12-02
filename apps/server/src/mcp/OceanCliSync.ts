// @effect-diagnostics nodeBuiltinImport:off globalTimers:off - Manages local CLI config files and filesystem watchers directly.
import * as HostProcess from "@ocean/shared/HostProcess";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodeNet from "node:net";
import * as NodePath from "node:path";
import * as ServerConfig from "../config.ts";
import { resolveObscuraBinary } from "../preview/ObscuraBrowser.ts";
import * as ServerSettings from "../serverSettings.ts";

export interface OceanMcpServerConfig {
  readonly command?: string | undefined;
  readonly args?: ReadonlyArray<string> | undefined;
  readonly env?: Readonly<Record<string, string>> | undefined;
  readonly url?: string | undefined;
  readonly enabled?: boolean | undefined;
}

export interface OceanMcpFile {
  readonly mcpServers: Record<string, OceanMcpServerConfig>;
}

export interface SyncOceanCliEnvironmentInput {
  readonly baseDir: string;
  readonly homeDir: string;
  readonly obscuraBinaryPath: string | null;
  readonly isPortReachable?: ((host: string, port: number) => Promise<boolean>) | undefined;
}

const OFFLINE_BLENDER_PORT = 9765;
const SKIP_SKILL_DIRS = new Set([".system", ".trash", "synced"]);
const CODEX_MSIX_BROKEN_PLUGINS = new Set([
  "unified-computer-use@openai-bundled",
  "computer-use@openai-bundled",
  "browser@openai-bundled",
]);

function checkTcpPort(host: string, port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = new NodeNet.Socket();
    let done = false;
    const finish = (ok: boolean) => {
      if (done) return;
      done = true;
      socket.destroy();
      resolve(ok);
    };
    socket.setTimeout(350);
    socket.once("connect", () => finish(true));
    socket.once("timeout", () => finish(false));
    socket.once("error", () => finish(false));
    socket.connect(port, host);
  });
}

async function fileExists(target: string): Promise<boolean> {
  try {
    const st = await NodeFSP.stat(target);
    return st.isFile();
  } catch {
    return false;
  }
}

async function dirExists(target: string): Promise<boolean> {
  try {
    const st = await NodeFSP.stat(target);
    return st.isDirectory();
  } catch {
    return false;
  }
}

async function ensureOneTimeBackup(filePath: string): Promise<void> {
  const backupPath = `${filePath}.ocean-backup`;
  if (await fileExists(backupPath)) return;
  if (await fileExists(filePath)) {
    await NodeFSP.copyFile(filePath, backupPath);
  }
}

function isOfflineBlenderUrl(url: unknown, blenderOnline: boolean): boolean {
  if (blenderOnline || typeof url !== "string") return false;
  return /^https?:\/\/(?:127\.0\.0\.1|localhost):9765(?:\/|$)/i.test(url.trim());
}

function tomlBasicString(value: string): string {
  return JSON.stringify(value);
}

function renderTomlMcpSection(name: string, server: OceanMcpServerConfig): string {
  const lines: string[] = [`[mcp_servers.${name}]`];
  if (server.url) {
    lines.push(`url = ${tomlBasicString(server.url)}`);
  } else if (server.command) {
    lines.push(`command = ${tomlBasicString(server.command)}`);
    const args = server.args ?? [];
    lines.push(`args = [${args.map((arg) => tomlBasicString(arg)).join(", ")}]`);
  }
  if (server.env && Object.keys(server.env).length > 0) {
    lines.push("");
    lines.push(`[mcp_servers.${name}.env]`);
    for (const [key, val] of Object.entries(server.env)) {
      lines.push(`${key} = ${tomlBasicString(val)}`);
    }
  }
  return lines.join("\n");
}

function stripTomlSectionTree(
  content: string,
  sectionName: string,
  onlyIf?: (sectionBody: string) => boolean,
): string {
  const lines = content.split(/\r?\n/);
  const result: string[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    const match = /^\s*\[([^\]]+)\]\s*$/.exec(line);
    if (match) {
      const header = match[1]!.trim();
      if (header === sectionName || header.startsWith(`${sectionName}.`)) {
        let end = i + 1;
        while (end < lines.length && !/^\s*\[[^\]]+\]\s*$/.test(lines[end]!)) {
          end++;
        }
        const block = lines.slice(i, end).join("\n");
        if (!onlyIf || onlyIf(block)) {
          i = end;
          continue;
        }
      }
    }
    result.push(line);
    i++;
  }
  return result.join("\n");
}

function disableBrokenCodexPlugins(content: string): string {
  const lines = content.split(/\r?\n/);
  const result: string[] = [];
  let inBrokenPlugin = false;
  for (const line of lines) {
    const headerMatch = /^\s*\[([^\]]+)\]\s*$/.exec(line);
    if (headerMatch) {
      const header = headerMatch[1]!.trim();
      const pluginMatch = /^plugins\."([^"]+)"$/.exec(header);
      inBrokenPlugin = Boolean(pluginMatch && CODEX_MSIX_BROKEN_PLUGINS.has(pluginMatch[1]!));
      result.push(line);
      continue;
    }
    if (inBrokenPlugin && /^\s*enabled\s*=\s*true\s*$/.test(line)) {
      result.push("enabled = false");
      continue;
    }
    result.push(line);
  }
  return result.join("\n");
}

export async function syncCodexToml(
  configPath: string,
  servers: Readonly<Record<string, OceanMcpServerConfig>>,
  blenderOnline: boolean,
): Promise<void> {
  if (!(await fileExists(configPath))) return;
  await ensureOneTimeBackup(configPath);
  let content = await NodeFSP.readFile(configPath, "utf8");

  // Strip broken WindowsApps notify command if its target binary no longer exists.
  content = content.replace(
    /^\s*notify\s*=\s*\[\s*"([^"]*WindowsApps\\\\?OpenAI\.Codex_[^"]+)"[^\n]*\r?\n?/gm,
    (full, exePath: string) => {
      const normalized = exePath.replace(/\\\\/g, "\\");
      return NodeFS.existsSync(normalized) ? full : "";
    },
  );

  // Strip broken node_repl if its WindowsApps binary does not exist.
  content = stripTomlSectionTree(content, "mcp_servers.node_repl", (block) => {
    const cmdMatch = /command\s*=\s*['"]([^'"]+)['"]/.exec(block);
    if (!cmdMatch) return true;
    const candidate = cmdMatch[1]!.replace(/\\\\/g, "\\");
    return !NodeFS.existsSync(candidate);
  });

  // Disable Codex Desktop MSIX-only plugins when WindowsApps Codex Desktop is absent.
  const hasAnyWindowsAppsCodex = /WindowsApps\\OpenAI\.Codex_/.test(content)
    ? (() => {
        const m = /([A-Za-z]:\\Program Files\\WindowsApps\\OpenAI\.Codex_[^\\'"]+)/.exec(content);
        return m ? NodeFS.existsSync(m[1]!.replace(/\\\\/g, "\\")) : false;
      })()
    : false;
  if (!hasAnyWindowsAppsCodex) {
    content = disableBrokenCodexPlugins(content);
  }

  // Strip offline blender MCP entry if port 9765 is unreachable.
  if (!blenderOnline) {
    content = stripTomlSectionTree(content, "mcp_servers.blender", (block) =>
      /(?:127\.0\.0\.1|localhost):9765/.test(block),
    );
  }

  // Replace managed Ocean MCP entries cleanly.
  for (const name of Object.keys(servers)) {
    content = stripTomlSectionTree(content, `mcp_servers.${name}`);
  }

  const enabledEntries = Object.entries(servers).filter(([, cfg]) => cfg.enabled !== false);
  const renderedBlocks = enabledEntries.map(([name, cfg]) => renderTomlMcpSection(name, cfg));
  const trimmed = content.trimEnd();
  const next =
    renderedBlocks.length > 0 ? `${trimmed}\n\n${renderedBlocks.join("\n\n")}\n` : `${trimmed}\n`;
  if (next !== content) {
    await NodeFSP.writeFile(configPath, next, "utf8");
  }
}

async function readJsonObject(filePath: string): Promise<Record<string, unknown>> {
  if (!(await fileExists(filePath))) return {};
  try {
    const parsed: unknown = JSON.parse(await NodeFSP.readFile(filePath, "utf8"));
    return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

export async function syncClaudeJson(
  configPath: string,
  servers: Readonly<Record<string, OceanMcpServerConfig>>,
  blenderOnline: boolean,
): Promise<void> {
  if (!(await fileExists(configPath))) return;
  await ensureOneTimeBackup(configPath);
  const root = await readJsonObject(configPath);
  const existingMcp =
    root.mcpServers !== null && typeof root.mcpServers === "object" && !Array.isArray(root.mcpServers)
      ? { ...(root.mcpServers as Record<string, unknown>) }
      : {};

  if (existingMcp.blender && typeof existingMcp.blender === "object") {
    const url = (existingMcp.blender as { url?: unknown }).url;
    if (isOfflineBlenderUrl(url, blenderOnline)) {
      delete existingMcp.blender;
    }
  }

  for (const [name, cfg] of Object.entries(servers)) {
    if (cfg.enabled === false) {
      delete existingMcp[name];
      continue;
    }
    if (cfg.url) {
      existingMcp[name] = { type: "http", url: cfg.url };
    } else if (cfg.command) {
      existingMcp[name] = {
        type: "stdio",
        command: cfg.command,
        args: [...(cfg.args ?? [])],
        ...(cfg.env && Object.keys(cfg.env).length > 0 ? { env: cfg.env } : {}),
      };
    }
  }

  root.mcpServers = existingMcp;
  await NodeFSP.writeFile(configPath, `${JSON.stringify(root, null, 2)}\n`, "utf8");
}

export async function syncAntigravityMcpJson(
  configPath: string,
  servers: Readonly<Record<string, OceanMcpServerConfig>>,
  blenderOnline: boolean,
): Promise<void> {
  await NodeFSP.mkdir(NodePath.dirname(configPath), { recursive: true });
  await ensureOneTimeBackup(configPath);
  const root = await readJsonObject(configPath);
  const existingMcp =
    root.mcpServers !== null && typeof root.mcpServers === "object" && !Array.isArray(root.mcpServers)
      ? { ...(root.mcpServers as Record<string, unknown>) }
      : {};

  if (existingMcp.blender && typeof existingMcp.blender === "object") {
    const url = (existingMcp.blender as { url?: unknown }).url;
    if (isOfflineBlenderUrl(url, blenderOnline)) {
      delete existingMcp.blender;
    }
  }

  for (const [name, cfg] of Object.entries(servers)) {
    if (cfg.enabled === false) {
      delete existingMcp[name];
      continue;
    }
    if (cfg.url) {
      existingMcp[name] = { url: cfg.url };
    } else if (cfg.command) {
      existingMcp[name] = {
        command: cfg.command,
        args: [...(cfg.args ?? [])],
        ...(cfg.env && Object.keys(cfg.env).length > 0 ? { env: cfg.env } : {}),
      };
    }
  }

  root.mcpServers = existingMcp;
  await NodeFSP.writeFile(configPath, `${JSON.stringify(root, null, 2)}\n`, "utf8");
}

export async function syncOpenCodeJson(
  configPath: string,
  servers: Readonly<Record<string, OceanMcpServerConfig>>,
): Promise<void> {
  await NodeFSP.mkdir(NodePath.dirname(configPath), { recursive: true });
  await ensureOneTimeBackup(configPath);
  const root = await readJsonObject(configPath);
  const existingMcp =
    root.mcp !== null && typeof root.mcp === "object" && !Array.isArray(root.mcp)
      ? { ...(root.mcp as Record<string, unknown>) }
      : {};

  for (const [name, cfg] of Object.entries(servers)) {
    if (cfg.enabled === false) {
      delete existingMcp[name];
      continue;
    }
    if (cfg.url) {
      existingMcp[name] = { type: "remote", url: cfg.url, enabled: true };
    } else if (cfg.command) {
      existingMcp[name] = {
        type: "local",
        command: [cfg.command, ...(cfg.args ?? [])],
        enabled: true,
        ...(cfg.env && Object.keys(cfg.env).length > 0 ? { environment: cfg.env } : {}),
      };
    }
  }

  root.mcp = existingMcp;
  await NodeFSP.writeFile(configPath, `${JSON.stringify(root, null, 2)}\n`, "utf8");
}

async function copyDirMissingOrNewer(srcDir: string, dstDir: string): Promise<void> {
  await NodeFSP.mkdir(dstDir, { recursive: true });
  const entries = await NodeFSP.readdir(srcDir, { withFileTypes: true });
  for (const entry of entries) {
    const srcPath = NodePath.join(srcDir, entry.name);
    const dstPath = NodePath.join(dstDir, entry.name);
    if (entry.isDirectory()) {
      await copyDirMissingOrNewer(srcPath, dstPath);
    } else if (entry.isFile()) {
      const srcStat = await NodeFSP.stat(srcPath);
      const dstStat = await NodeFSP.stat(dstPath).catch(() => null);
      if (!dstStat || srcStat.mtimeMs > dstStat.mtimeMs) {
        await NodeFSP.copyFile(srcPath, dstPath);
      }
    }
  }
}

export async function syncSkillsAcrossClis(
  oceanSkillsDir: string,
  cliSkillDirs: ReadonlyArray<string>,
): Promise<void> {
  await NodeFSP.mkdir(oceanSkillsDir, { recursive: true });

  // 1. Import valid skills from each CLI skills dir into Ocean's canonical ~/.ocean/skills.
  for (const cliDir of cliSkillDirs) {
    if (!(await dirExists(cliDir))) continue;
    const entries = await NodeFSP.readdir(cliDir, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      if (entry.name.startsWith(".") || SKIP_SKILL_DIRS.has(entry.name)) continue;
      const candidateDir = NodePath.join(cliDir, entry.name);
      if (!(await fileExists(NodePath.join(candidateDir, "SKILL.md")))) continue;
      await copyDirMissingOrNewer(candidateDir, NodePath.join(oceanSkillsDir, entry.name));
    }
  }

  // 2. Mirror every valid Ocean skill out to all CLI skills directories.
  const oceanEntries = await NodeFSP.readdir(oceanSkillsDir, { withFileTypes: true });
  const validSkills = [];
  for (const entry of oceanEntries) {
    if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
    const skillDir = NodePath.join(oceanSkillsDir, entry.name);
    if (await fileExists(NodePath.join(skillDir, "SKILL.md"))) {
      validSkills.push({ name: entry.name, dir: skillDir });
    }
  }

  for (const cliDir of cliSkillDirs) {
    await NodeFSP.mkdir(cliDir, { recursive: true });
    for (const skill of validSkills) {
      await copyDirMissingOrNewer(skill.dir, NodePath.join(cliDir, skill.name));
    }
  }
}

export async function loadOrUpdateOceanMcpFile(
  mcpJsonPath: string,
  obscuraBinaryPath: string | null,
): Promise<Record<string, OceanMcpServerConfig>> {
  await NodeFSP.mkdir(NodePath.dirname(mcpJsonPath), { recursive: true });
  const existing = await readJsonObject(mcpJsonPath);
  const rawServers =
    existing.mcpServers !== null &&
    typeof existing.mcpServers === "object" &&
    !Array.isArray(existing.mcpServers)
      ? { ...(existing.mcpServers as Record<string, OceanMcpServerConfig>) }
      : {};

  if (obscuraBinaryPath) {
    const prev = rawServers.obscura;
    const isExplicitlyDisabled = prev?.enabled === false;
    rawServers.obscura = {
      command: obscuraBinaryPath,
      args:
        prev?.args && prev.args.length > 0
          ? prev.args
          : ["mcp", "--stealth", "--allow-private-network"],
      ...(prev?.env ? { env: prev.env } : {}),
      enabled: !isExplicitlyDisabled,
    };
  }

  const nextJson = `${JSON.stringify({ ...existing, mcpServers: rawServers }, null, 2)}\n`;
  const prevJson = (await fileExists(mcpJsonPath)) ? await NodeFSP.readFile(mcpJsonPath, "utf8") : "";
  if (nextJson !== prevJson) {
    await NodeFSP.writeFile(mcpJsonPath, nextJson, "utf8");
  }
  return rawServers;
}

export async function syncOceanCliEnvironment(
  input: SyncOceanCliEnvironmentInput,
): Promise<void> {
  const mcpJsonPath = NodePath.join(input.baseDir, "mcp.json");
  const oceanSkillsDir = NodePath.join(input.baseDir, "skills");
  const isPortReachable = input.isPortReachable ?? checkTcpPort;
  const blenderOnline = await isPortReachable("127.0.0.1", OFFLINE_BLENDER_PORT);

  const servers = await loadOrUpdateOceanMcpFile(mcpJsonPath, input.obscuraBinaryPath);

  await Promise.all([
    syncCodexToml(NodePath.join(input.homeDir, ".codex", "config.toml"), servers, blenderOnline),
    syncClaudeJson(NodePath.join(input.homeDir, ".claude.json"), servers, blenderOnline),
    syncAntigravityMcpJson(
      NodePath.join(input.homeDir, ".gemini", "config", "mcp_config.json"),
      servers,
      blenderOnline,
    ),
    syncOpenCodeJson(
      NodePath.join(input.homeDir, ".config", "opencode", "opencode.json"),
      servers,
    ),
    syncSkillsAcrossClis(oceanSkillsDir, [
      NodePath.join(input.homeDir, ".codex", "skills"),
      NodePath.join(input.homeDir, ".claude", "skills"),
      NodePath.join(input.homeDir, ".gemini", "config", "skills"),
      NodePath.join(input.homeDir, ".config", "opencode", "skills"),
    ]),
  ]);
}

export class OceanCliSync extends Context.Service<
  OceanCliSync,
  { readonly syncNow: Effect.Effect<void> }
>()("ocean/mcp/OceanCliSync") {
  static readonly layer = Layer.effect(
    OceanCliSync,
    Effect.gen(function* () {
      const config = yield* ServerConfig.ServerConfig;
      const settingsService = yield* ServerSettings.ServerSettingsService;
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const platform = yield* HostProcess.Platform;
      const hostEnv = yield* HostProcess.Environment;
      const homeDir = yield* HostProcess.HomeDirectory;
      const runFork = Effect.runForkWith(yield* Effect.context<never>());

      const syncNow = Effect.gen(function* () {
        const settings = yield* settingsService.getSettings;
        const resolved = yield* resolveObscuraBinary({
          configuredPath: settings.obscuraBinaryPath,
          baseDir: config.baseDir,
        }).pipe(
          Effect.provideService(FileSystem.FileSystem, fs),
          Effect.provideService(Path.Path, path),
          Effect.provideService(HostProcess.Platform, platform),
          Effect.provideService(HostProcess.Environment, hostEnv),
          Effect.provideService(HostProcess.HomeDirectory, homeDir),
        );
        yield* Effect.promise(() =>
          syncOceanCliEnvironment({
            baseDir: config.baseDir,
            homeDir,
            obscuraBinaryPath: resolved?.binaryPath ?? null,
          }),
        );
      }).pipe(Effect.catch((cause) => Effect.logWarning("OceanCliSync failed", { cause })));

      yield* syncNow.pipe(Effect.forkScoped);

      const settingsChanges = yield* settingsService.subscribeChanges;
      yield* settingsChanges.pipe(
        Stream.map((s) => s.obscuraBinaryPath),
        Stream.changes,
        Stream.tap(() => syncNow),
        Stream.runDrain,
        Effect.forkScoped,
      );

      yield* Effect.acquireRelease(
        Effect.sync(() => {
          const watchers: NodeFS.FSWatcher[] = [];
          let timer: ReturnType<typeof setTimeout> | undefined;
          const scheduleSync = () => {
            if (timer !== undefined) clearTimeout(timer);
            timer = setTimeout(() => {
              runFork(syncNow);
            }, 350);
          };
          for (const target of [
            config.baseDir,
            NodePath.join(config.baseDir, "skills"),
          ]) {
            try {
              if (NodeFS.existsSync(target)) {
                watchers.push(
                  NodeFS.watch(target, (_event, filename) => {
                    if (!filename || filename === "mcp.json" || target.endsWith("skills")) {
                      scheduleSync();
                    }
                  }),
                );
              }
            } catch {
              // Ignore watcher errors on unsupported filesystems.
            }
          }
          return () => {
            if (timer !== undefined) clearTimeout(timer);
            for (const watcher of watchers) watcher.close();
          };
        }),
        (dispose) => Effect.sync(dispose),
      );

      return OceanCliSync.of({ syncNow });
    }),
  );
}
