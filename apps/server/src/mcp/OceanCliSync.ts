// @effect-diagnostics nodeBuiltinImport:off globalTimers:off - Manages local CLI config files and filesystem watchers directly.
import * as HostProcess from "@ocean/shared/HostProcess";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodeNet from "node:net";
import * as NodePath from "node:path";
import * as ServerConfig from "../config.ts";
import { resolveObscuraBinary } from "../preview/ObscuraBrowser.ts";
import * as ServerActivation from "../serverActivation.ts";
import * as ServerSettings from "../serverSettings.ts";
import { bundledSkillsDir, syncBundledSkills } from "./bundledSkills.ts";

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
  readonly bundledSkillsDir?: string;
  readonly recordWrite?: (file: string) => Promise<void>;
  readonly isPortReachable?: ((host: string, port: number) => Promise<boolean>) | undefined;
  /** Servers removed from mcp.json whose entries must still be stripped from the agent configs. */
  readonly retiredServers?: ReadonlyArray<string>;
}

const SKIP_SKILL_DIRS = new Set([".system", ".trash", "synced"]);
const CODEX_MSIX_BROKEN_PLUGINS = new Set([
  "unified-computer-use@openai-bundled",
  "computer-use@openai-bundled",
  "browser@openai-bundled",
]);

export function checkTcpPort(host: string, port: number): Promise<boolean> {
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

/** Loopback host and port of a local MCP app, or `undefined` when the URL is not local. */
export function loopbackTarget(
  url: string,
): { readonly host: string; readonly port: number } | undefined {
  let parsed: URL;
  try {
    parsed = new URL(url.trim());
  } catch {
    return undefined;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return undefined;
  const host = parsed.hostname.replace(/^\[(.*)\]$/, "$1");
  if (host !== "127.0.0.1" && host !== "localhost" && host !== "::1") return undefined;
  const port = parsed.port === "" ? (parsed.protocol === "https:" ? 443 : 80) : Number(parsed.port);
  return { host, port };
}

/** A retired name is disabled, so each provider sync strips its managed entry. A live server wins. */
function withRetiredServers(
  servers: Readonly<Record<string, OceanMcpServerConfig>>,
  retired: ReadonlyArray<string>,
): Record<string, OceanMcpServerConfig> {
  const merged: Record<string, OceanMcpServerConfig> = { ...servers };
  for (const name of retired) {
    if (merged[name] === undefined) merged[name] = { enabled: false };
  }
  return merged;
}

async function probeOfflineServers(
  servers: Readonly<Record<string, OceanMcpServerConfig>>,
  isPortReachable: (host: string, port: number) => Promise<boolean>,
): Promise<ReadonlySet<string>> {
  const targets = Object.entries(servers).flatMap(([name, cfg]) => {
    if (cfg.url === undefined) return [];
    const target = loopbackTarget(cfg.url);
    return target === undefined ? [] : [{ name, ...target }];
  });
  const probed = await Promise.all(
    targets.map(async (target) => ({
      name: target.name,
      online: await isPortReachable(target.host, target.port).catch(() => false),
    })),
  );
  return new Set(probed.filter((result) => !result.online).map((result) => result.name));
}

function hasLoopbackServer(servers: Readonly<Record<string, OceanMcpServerConfig>>): boolean {
  return Object.values(servers).some(
    (cfg) => cfg.url !== undefined && loopbackTarget(cfg.url) !== undefined,
  );
}

function sameServerSet(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  if (a.size !== b.size) return false;
  for (const name of a) if (!b.has(name)) return false;
  return true;
}

/** `applied` is the offline set of the last sync that completed; `undefined` means none has. */
export function offlineSetNeedsSync(
  applied: ReadonlySet<string> | undefined,
  probed: ReadonlySet<string>,
): boolean {
  return applied === undefined || !sameServerSet(applied, probed);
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

const TOML_HEADER = /^\s*\[\[?\s*((?:"[^"]*"|'[^']*'|[^\]"'])+?)\s*\]\]?\s*(?:#.*)?$/;

/** Dotted key of a `[table]` or `[[array.table]]` header line, with quoting removed. */
function tomlHeaderName(line: string): string | undefined {
  const match = TOML_HEADER.exec(line);
  if (!match) return undefined;
  return [...match[1]!.matchAll(/"([^"]*)"|'([^']*)'|([^.\s"']+)/g)]
    .map((part) => part[1] ?? part[2] ?? part[3]!)
    .join(".");
}

function stripTomlSectionTree(
  content: string,
  sectionName: string,
  onlyIf?: (sectionBody: string) => boolean,
): string {
  const lines = content.split(/\r?\n/);
  const blocks: Array<{ readonly start: number; readonly end: number }> = [];
  let i = 0;
  while (i < lines.length) {
    const header = tomlHeaderName(lines[i]!);
    if (header !== undefined && (header === sectionName || header.startsWith(`${sectionName}.`))) {
      let end = i + 1;
      while (end < lines.length && tomlHeaderName(lines[end]!) === undefined) end++;
      blocks.push({ start: i, end });
      i = end;
    } else {
      i++;
    }
  }
  if (blocks.length === 0) return content;
  // One decision for the whole tree so a parent and its subtables are removed together.
  const tree = blocks.map((block) => lines.slice(block.start, block.end).join("\n")).join("\n");
  if (onlyIf && !onlyIf(tree)) return content;
  const result: string[] = [];
  let cursor = 0;
  for (const block of blocks) {
    result.push(...lines.slice(cursor, block.start));
    cursor = block.end;
  }
  result.push(...lines.slice(cursor));
  return result.join("\n");
}

function disableBrokenCodexPlugins(content: string): string {
  const lines = content.split(/\r?\n/);
  const result: string[] = [];
  let inBrokenPlugin = false;
  for (const line of lines) {
    const header = tomlHeaderName(line);
    if (header !== undefined) {
      inBrokenPlugin = [...CODEX_MSIX_BROKEN_PLUGINS].some((id) => header === `plugins.${id}`);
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

async function syncCodexToml(
  configPath: string,
  servers: Readonly<Record<string, OceanMcpServerConfig>>,
  offline: ReadonlySet<string>,
  warn: SyncWarn,
): Promise<void> {
  if (!(await fileExists(configPath))) return;
  await ensureOneTimeBackup(configPath);
  const previous = await NodeFSP.readFile(configPath, "utf8");
  let content = previous;

  // Strip broken WindowsApps notify command if its target binary no longer exists.
  content = content.replace(
    /^\s*notify\s*=\s*\[\s*"([^"]*WindowsApps\\\\?OpenAI\.Codex_[^"]+)"[^\n]*\r?\n?/gm,
    (full, exePath: string) => {
      const normalized = exePath.replace(/\\\\/g, "\\");
      return NodeFS.existsSync(normalized) ? full : "";
    },
  );

  // Strip node_repl only when it points at an absolute WindowsApps binary that no longer exists;
  // a bare command resolves through PATH and is not ours to judge.
  content = stripTomlSectionTree(content, "mcp_servers.node_repl", (block) => {
    const cmdMatch = /^\s*command\s*=\s*['"]([^'"]+)['"]/m.exec(block);
    if (!cmdMatch) return false;
    const candidate = cmdMatch[1]!.replace(/\\\\/g, "\\");
    return (
      /(?:^|[\\/])WindowsApps[\\/]/.test(candidate) &&
      (NodePath.win32.isAbsolute(candidate) || NodePath.posix.isAbsolute(candidate)) &&
      !NodeFS.existsSync(candidate)
    );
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

  // Replace managed Ocean MCP entries cleanly.
  for (const name of Object.keys(servers)) {
    content = stripTomlSectionTree(content, `mcp_servers.${name}`);
  }

  const enabledEntries = Object.entries(servers).filter(
    ([name, cfg]) => cfg.enabled !== false && !offline.has(name),
  );
  const renderedBlocks = enabledEntries.map(([name, cfg]) => renderTomlMcpSection(name, cfg));
  const trimmed = content.trimEnd();
  const next =
    renderedBlocks.length > 0
      ? [trimmed, renderedBlocks.join("\n\n")].filter(Boolean).join("\n\n") + "\n"
      : `${trimmed}\n`;
  if (next !== previous) {
    await writeTextAtomicIfUnchanged(configPath, next, previous, warn);
  }
}

export async function readOptionalText(filePath: string): Promise<string | undefined> {
  try {
    return await NodeFSP.readFile(filePath, "utf8");
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code !== "ENOENT") throw cause;
    return undefined;
  }
}

/** A missing file is an empty config; unparseable content is `undefined` so callers skip the file. */
export function parseJsonObject(content: string | undefined): Record<string, unknown> | undefined {
  if (content === undefined) return {};
  try {
    const parsed: unknown = JSON.parse(content.replace(/^﻿/, ""));
    return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

type SyncWarn = (message: string) => void;

/**
 * Replaces the file via temp file + rename, but only if it still holds `previous`; a concurrent
 * writer (the CLI itself) wins over us.
 */
export async function writeTextAtomicIfUnchanged(
  filePath: string,
  content: string,
  previous: string | undefined,
  warn: SyncWarn,
): Promise<boolean> {
  const target = await NodeFSP.realpath(filePath).catch(() => filePath);
  const temporary = `${target}.ocean-${NodeCrypto.randomUUID()}.tmp`;
  try {
    await NodeFSP.writeFile(temporary, content, "utf8");
    const mode = await NodeFSP.stat(target).then(
      (stat) => stat.mode & 0o777,
      () => undefined,
    );
    if (mode !== undefined) await NodeFSP.chmod(temporary, mode).catch(() => {});
    if ((await readOptionalText(target)) !== previous) {
      warn(`Skipped ${filePath}: it changed while Ocean was syncing.`);
      return false;
    }
    await NodeFSP.rename(temporary, target);
    return true;
  } finally {
    await NodeFSP.rm(temporary, { force: true }).catch(() => {});
  }
}

export async function writeJsonIfChanged(
  filePath: string,
  value: Record<string, unknown>,
  previous: string | undefined,
  warn: SyncWarn,
): Promise<boolean> {
  const serialized = `${JSON.stringify(value, null, 2)}\n`;
  if (previous === serialized) return false;
  return writeTextAtomicIfUnchanged(filePath, serialized, previous, warn);
}

async function syncClaudeJson(
  configPath: string,
  servers: Readonly<Record<string, OceanMcpServerConfig>>,
  offline: ReadonlySet<string>,
  warn: SyncWarn,
): Promise<void> {
  if (!(await fileExists(configPath))) return;
  await ensureOneTimeBackup(configPath);
  const previous = await readOptionalText(configPath);
  const root = parseJsonObject(previous);
  if (root === undefined) {
    warn(`Skipped ${configPath}: it is not a valid JSON object.`);
    return;
  }
  const existingMcp =
    root.mcpServers !== null &&
    typeof root.mcpServers === "object" &&
    !Array.isArray(root.mcpServers)
      ? { ...(root.mcpServers as Record<string, unknown>) }
      : {};

  for (const [name, cfg] of Object.entries(servers)) {
    if (cfg.enabled === false || offline.has(name)) {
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
  await writeJsonIfChanged(configPath, root, previous, warn);
}

async function syncAntigravityMcpJson(
  configPath: string,
  servers: Readonly<Record<string, OceanMcpServerConfig>>,
  offline: ReadonlySet<string>,
  warn: SyncWarn,
): Promise<void> {
  await NodeFSP.mkdir(NodePath.dirname(configPath), { recursive: true });
  await ensureOneTimeBackup(configPath);
  const previous = await readOptionalText(configPath);
  const root = parseJsonObject(previous);
  if (root === undefined) {
    warn(`Skipped ${configPath}: it is not a valid JSON object.`);
    return;
  }
  const existingMcp =
    root.mcpServers !== null &&
    typeof root.mcpServers === "object" &&
    !Array.isArray(root.mcpServers)
      ? { ...(root.mcpServers as Record<string, unknown>) }
      : {};

  for (const [name, cfg] of Object.entries(servers)) {
    if (cfg.enabled === false || offline.has(name)) {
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
  await writeJsonIfChanged(configPath, root, previous, warn);
}

async function syncOpenCodeJson(
  configPath: string,
  servers: Readonly<Record<string, OceanMcpServerConfig>>,
  offline: ReadonlySet<string>,
  warn: SyncWarn,
): Promise<void> {
  await NodeFSP.mkdir(NodePath.dirname(configPath), { recursive: true });
  await ensureOneTimeBackup(configPath);
  const previous = await readOptionalText(configPath);
  const root = parseJsonObject(previous);
  if (root === undefined) {
    warn(`Skipped ${configPath}: it is not a valid JSON object.`);
    return;
  }
  const existingMcp =
    root.mcp !== null && typeof root.mcp === "object" && !Array.isArray(root.mcp)
      ? { ...(root.mcp as Record<string, unknown>) }
      : {};

  for (const [name, cfg] of Object.entries(servers)) {
    if (cfg.enabled === false || offline.has(name)) {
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
  await writeJsonIfChanged(configPath, root, previous, warn);
}

async function copyDirMissingOrNewer(srcDir: string, dstDir: string): Promise<boolean> {
  let changed = (await NodeFSP.mkdir(dstDir, { recursive: true })) !== undefined;
  const entries = await NodeFSP.readdir(srcDir, { withFileTypes: true });
  for (const entry of entries) {
    const srcPath = NodePath.join(srcDir, entry.name);
    const dstPath = NodePath.join(dstDir, entry.name);
    if (entry.isDirectory()) {
      changed = (await copyDirMissingOrNewer(srcPath, dstPath)) || changed;
    } else if (entry.isFile()) {
      const srcStat = await NodeFSP.stat(srcPath);
      const dstStat = await NodeFSP.stat(dstPath).catch(() => null);
      if (!dstStat || Math.floor(srcStat.mtimeMs) > Math.floor(dstStat.mtimeMs)) {
        await NodeFSP.copyFile(srcPath, dstPath);
        await NodeFSP.utimes(dstPath, srcStat.atime, srcStat.mtime);
        changed = true;
      }
    }
  }
  return changed;
}

async function syncSkillsAcrossClis(
  oceanSkillsDir: string,
  cliSkillDirs: ReadonlyArray<string>,
  managedSkills: ReadonlySet<string> = new Set(),
  recordWrite?: (file: string) => Promise<void>,
): Promise<void> {
  await NodeFSP.mkdir(oceanSkillsDir, { recursive: true });

  // 1. Import valid skills from each CLI skills dir into Ocean's canonical ~/.ocean/skills.
  for (const cliDir of cliSkillDirs) {
    if (!(await dirExists(cliDir))) continue;
    const entries = await NodeFSP.readdir(cliDir, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      if (
        entry.name.startsWith(".") ||
        SKIP_SKILL_DIRS.has(entry.name) ||
        managedSkills.has(entry.name)
      )
        continue;
      const candidateDir = NodePath.join(cliDir, entry.name);
      if (!(await fileExists(NodePath.join(candidateDir, "SKILL.md")))) continue;
      const dest = NodePath.join(oceanSkillsDir, entry.name);
      if (await copyDirMissingOrNewer(candidateDir, dest)) await recordWrite?.(dest);
    }
  }

  // 2. Mirror every valid Ocean skill out to all CLI skills directories.
  const oceanEntries = await NodeFSP.readdir(oceanSkillsDir, { withFileTypes: true });
  const validSkills = [];
  for (const entry of oceanEntries) {
    if (!entry.isDirectory() || entry.name.startsWith(".") || managedSkills.has(entry.name))
      continue;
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

const isOptional = (value: unknown, check: (value: unknown) => boolean) =>
  value === undefined || check(value);
const isString = (value: unknown): value is string => typeof value === "string";

function isOceanMcpServerConfig(value: unknown): value is OceanMcpServerConfig {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const cfg = value as Record<string, unknown>;
  return (
    (isString(cfg.url) || isString(cfg.command)) &&
    isOptional(cfg.url, isString) &&
    isOptional(cfg.command, isString) &&
    isOptional(cfg.args, (args) => Array.isArray(args) && args.every(isString)) &&
    isOptional(
      cfg.env,
      (env) =>
        env !== null &&
        typeof env === "object" &&
        !Array.isArray(env) &&
        Object.values(env).every(isString),
    ) &&
    isOptional(cfg.enabled, (enabled) => typeof enabled === "boolean")
  );
}

/**
 * The entries Ocean can act on from an `mcpServers` value. A malformed entry is skipped and named in
 * `skipped`; callers keep it in the file, so one bad entry never deletes or rewrites its neighbours.
 */
export function readableOceanMcpServers(raw: unknown): {
  readonly servers: Record<string, OceanMcpServerConfig>;
  readonly skipped: ReadonlyArray<string>;
} {
  const servers: Record<string, OceanMcpServerConfig> = {};
  const skipped: string[] = [];
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return { servers, skipped };
  for (const [name, value] of Object.entries(raw)) {
    if (isOceanMcpServerConfig(value)) servers[name] = value;
    else skipped.push(name);
  }
  return { servers, skipped };
}

async function loadOrUpdateOceanMcpFile(
  mcpJsonPath: string,
  obscuraBinaryPath: string | null,
  warn: SyncWarn,
  recordWrite?: (file: string) => Promise<void>,
): Promise<Record<string, OceanMcpServerConfig>> {
  await NodeFSP.mkdir(NodePath.dirname(mcpJsonPath), { recursive: true });
  const previous = await readOptionalText(mcpJsonPath);
  const existing = parseJsonObject(previous);
  if (existing === undefined) {
    warn(`Skipped ${mcpJsonPath}: it is not a valid JSON object.`);
    return {};
  }
  const rawServers =
    existing.mcpServers !== null &&
    typeof existing.mcpServers === "object" &&
    !Array.isArray(existing.mcpServers)
      ? { ...(existing.mcpServers as Record<string, unknown>) }
      : {};

  if (obscuraBinaryPath) {
    const prev = readableOceanMcpServers(rawServers).servers.obscura;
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

  if (
    await writeJsonIfChanged(mcpJsonPath, { ...existing, mcpServers: rawServers }, previous, warn)
  ) {
    await recordWrite?.(mcpJsonPath);
  }
  const { servers, skipped } = readableOceanMcpServers(rawServers);
  for (const name of skipped) {
    warn(`Skipped malformed MCP server "${name}" in ${mcpJsonPath}; its entry was left unchanged.`);
  }
  return servers;
}

async function readOceanMcpServers(
  mcpJsonPath: string,
): Promise<Record<string, OceanMcpServerConfig>> {
  const root = parseJsonObject(await readOptionalText(mcpJsonPath));
  return readableOceanMcpServers(root?.mcpServers).servers;
}

export async function syncOceanCliEnvironment(
  input: SyncOceanCliEnvironmentInput,
): Promise<{ readonly warnings: ReadonlyArray<string>; readonly offline: ReadonlySet<string> }> {
  const warnings: string[] = [];
  const warn: SyncWarn = (message) => {
    warnings.push(message);
  };
  const mcpJsonPath = NodePath.join(input.baseDir, "mcp.json");
  const oceanSkillsDir = NodePath.join(input.baseDir, "skills");
  const isPortReachable = input.isPortReachable ?? checkTcpPort;

  const servers = await loadOrUpdateOceanMcpFile(
    mcpJsonPath,
    input.obscuraBinaryPath,
    warn,
    input.recordWrite,
  );
  const offline = await probeOfflineServers(servers, isPortReachable);
  const providerServers = withRetiredServers(servers, input.retiredServers ?? []);
  const cliSkillDirs = [
    NodePath.join(input.homeDir, ".codex", "skills"),
    NodePath.join(input.homeDir, ".claude", "skills"),
    NodePath.join(input.homeDir, ".gemini", "config", "skills"),
    NodePath.join(input.homeDir, ".config", "opencode", "skills"),
  ];

  const results = await Promise.allSettled([
    syncCodexToml(
      NodePath.join(input.homeDir, ".codex", "config.toml"),
      providerServers,
      offline,
      warn,
    ),
    syncClaudeJson(NodePath.join(input.homeDir, ".claude.json"), providerServers, offline, warn),
    syncAntigravityMcpJson(
      NodePath.join(input.homeDir, ".gemini", "config", "mcp_config.json"),
      providerServers,
      offline,
      warn,
    ),
    syncOpenCodeJson(
      NodePath.join(input.homeDir, ".config", "opencode", "opencode.json"),
      providerServers,
      offline,
      warn,
    ),
    (async () => {
      await NodeFSP.mkdir(oceanSkillsDir, { recursive: true });
      const managed =
        input.bundledSkillsDir === undefined
          ? undefined
          : await syncBundledSkills({
              source: input.bundledSkillsDir,
              destination: oceanSkillsDir,
              cliSkillDirs,
              recordWrite: input.recordWrite,
            });
      await syncSkillsAcrossClis(oceanSkillsDir, cliSkillDirs, managed, input.recordWrite);
    })(),
  ]);
  const failure = results.find((result) => result.status === "rejected");
  if (failure) throw failure.reason;
  return { warnings, offline };
}

export function makeCliSyncWriteTracker() {
  const writes = new Map<string, string>();
  const fingerprint = async (file: string) => {
    const stat = await NodeFSP.lstat(file, { bigint: true }).catch(() => undefined);
    return stat === undefined
      ? undefined
      : `${stat.ino}/${stat.ctimeNs}/${stat.mtimeNs}/${stat.size}`;
  };
  return {
    async recordWrite(file: string) {
      const signature = await fingerprint(file);
      if (signature !== undefined) writes.set(file, signature);
    },
    async hasExternalChange(files: ReadonlyArray<string>) {
      let changed = false;
      for (const file of files) {
        if (writes.get(file) === undefined || writes.get(file) !== (await fingerprint(file))) {
          writes.delete(file);
          changed = true;
        }
      }
      return changed;
    },
  };
}

class OceanCliSyncError extends Schema.TaggedError<
  OceanCliSyncError,
  { readonly brand: unique symbol }
>()("OceanCliSyncError", { cause: Schema.Defect() }) {}

export class OceanCliSync extends Context.Service<
  OceanCliSync,
  {
    readonly syncNow: Effect.Effect<void>;
    /** Call after removing servers from mcp.json, so their entries are stripped from agent configs. */
    readonly retireServers: (names: ReadonlyArray<string>) => Effect.Effect<void>;
  }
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
      const writeTracker = makeCliSyncWriteTracker();
      const requests = yield* Queue.unbounded<ReadonlyArray<string> | null>();
      const semaphore = yield* Semaphore.make(1);

      // Only a completed sync records its offline set. The re-probe compares against that, so a sync
      // that failed is retried on the next probe even though the probed set did not change.
      const lastOffline = yield* Ref.make<ReadonlySet<string> | undefined>(undefined);
      // A re-probe retry waits in the queue until the consumer takes it; never queue a second one.
      const retryQueued = yield* Ref.make(false);
      // Removed servers are no longer in mcp.json, so their names wait here until a sync applies them.
      const retired = yield* Ref.make<ReadonlySet<string>>(new Set());
      const sync = Effect.gen(function* () {
        const settings = yield* settingsService.getSettings;
        const retiredNow = yield* Ref.get(retired);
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
        const result = yield* Effect.tryPromise({
          try: () =>
            syncOceanCliEnvironment({
              baseDir: config.baseDir,
              homeDir,
              obscuraBinaryPath: resolved?.binaryPath ?? null,
              bundledSkillsDir,
              recordWrite: writeTracker.recordWrite,
              retiredServers: [...retiredNow],
            }),
          catch: (cause) => new OceanCliSyncError({ cause }),
        }).pipe(Effect.uninterruptible);
        yield* Ref.set(lastOffline, result.offline);
        yield* Ref.update(
          retired,
          (current) => new Set([...current].filter((name) => !retiredNow.has(name))),
        );
        for (const message of result.warnings) yield* Effect.logWarning(message);
      }).pipe(Effect.catch((cause) => Effect.logWarning("OceanCliSync failed", { cause })));
      const syncNow = semaphore.withPermits(1)(sync);
      const retireServers = (names: ReadonlyArray<string>) =>
        Ref.update(retired, (current) => new Set([...current, ...names])).pipe(
          Effect.andThen(syncNow),
        );

      // A local MCP app can start after we synced; re-probe so its CLI entry comes back.
      yield* Effect.gen(function* () {
        const servers = yield* Effect.promise(() =>
          readOceanMcpServers(path.join(config.baseDir, "mcp.json")),
        );
        if (!hasLoopbackServer(servers)) return;
        const offline = yield* Effect.promise(() => probeOfflineServers(servers, checkTcpPort));
        const applied = yield* Ref.get(lastOffline);
        if (!offlineSetNeedsSync(applied, offline)) return;
        if (yield* Ref.getAndSet(retryQueued, true)) return;
        yield* Queue.offer(requests, null);
      }).pipe(
        Effect.catchCause((cause) => Effect.logWarning("OceanCliSync probe failed", { cause })),
        Effect.repeat(Schedule.spaced("30 seconds")),
        Effect.forkScoped,
      );

      const settingsChanges = yield* settingsService.subscribeChanges;
      yield* settingsChanges.pipe(
        Stream.map((s) => s.obscuraBinaryPath),
        Stream.changes,
        Stream.tap(() => Queue.offer(requests, null)),
        Stream.runDrain,
        Effect.forkScoped,
      );

      yield* ServerActivation.forkParked(
        Effect.gen(function* () {
          const skills = path.join(config.baseDir, "skills");
          yield* fs.makeDirectory(skills, { recursive: true }).pipe(Effect.ignore);
          yield* Effect.acquireRelease(
            Effect.sync(() => {
              const watchers: NodeFS.FSWatcher[] = [];
              const dirty = new Set<string>();
              let timer: ReturnType<typeof setTimeout> | undefined;
              const watch = (dir: string, include: (name: string) => boolean) => {
                try {
                  watchers.push(
                    NodeFS.watch(dir, (_event, name) => {
                      if (name && !include(name)) return;
                      dirty.add(name ? path.join(dir, name) : dir);
                      if (timer !== undefined) clearTimeout(timer);
                      timer = setTimeout(() => {
                        Queue.offerUnsafe(requests, [...dirty]);
                        dirty.clear();
                      }, 350);
                    }).on("error", () => {}),
                  );
                } catch {
                  // Filesystem watchers are unavailable on some mounts.
                }
              };
              watch(config.baseDir, (name) => name === "mcp.json");
              watch(skills, (name) => !name.startsWith("."));
              return () => {
                if (timer !== undefined) clearTimeout(timer);
                for (const watcher of watchers) watcher.close();
              };
            }),
            (dispose) => Effect.sync(dispose),
          );
          yield* syncNow;
          return yield* Effect.forever(
            Queue.take(requests).pipe(
              Effect.flatMap((files) =>
                semaphore.withPermits(1)(
                  Effect.gen(function* () {
                    yield* Ref.set(retryQueued, false);
                    if (
                      files === null ||
                      (yield* Effect.promise(() => writeTracker.hasExternalChange(files)))
                    ) {
                      yield* sync;
                    }
                  }),
                ),
              ),
            ),
          );
        }),
      );

      return OceanCliSync.of({ syncNow, retireServers });
    }),
  );
}
