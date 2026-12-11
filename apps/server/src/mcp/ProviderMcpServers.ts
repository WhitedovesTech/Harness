// @effect-diagnostics nodeBuiltinImport:off - Reads provider CLI config files directly, as OceanCliSync does.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import { ProviderDriverKind, type ProviderMcpServer } from "@ocean/contracts";

const CLAUDE = ProviderDriverKind.make("claudeAgent");
const CODEX = ProviderDriverKind.make("codex");
const CURSOR = ProviderDriverKind.make("cursor");
const ANTIGRAVITY = ProviderDriverKind.make("antigravity");
const OPENCODE = ProviderDriverKind.make("opencode");

type Entry = Omit<ProviderMcpServer, "driver" | "scope">;

async function readText(file: string): Promise<string | undefined> {
  try {
    return (await NodeFSP.readFile(file, "utf8")).replace(/^﻿/, "");
  } catch {
    return undefined;
  }
}

async function readJsonObject(file: string): Promise<Record<string, unknown> | undefined> {
  const text = await readText(file);
  if (text === undefined) return undefined;
  try {
    const parsed: unknown = JSON.parse(text);
    return isRecord(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** Servers keyed by name in a `{ name: { command | url, type?, disabled? } }` map. */
function fromJsonMap(value: unknown): ReadonlyArray<Entry> {
  if (!isRecord(value)) return [];
  return Object.entries(value).flatMap(([name, config]) => {
    if (name.trim() === "" || !isRecord(config)) return [];
    const type = typeof config.type === "string" ? config.type : undefined;
    const remote =
      typeof config.url === "string" ||
      typeof config.serverUrl === "string" ||
      typeof config.httpUrl === "string" ||
      type === "http" ||
      type === "sse" ||
      type === "remote";
    const local = typeof config.command === "string" || type === "stdio" || type === "local";
    return [
      {
        name,
        transport: remote ? "http" : local ? "stdio" : "unknown",
        enabled: config.disabled !== true && config.enabled !== false,
      } satisfies Entry,
    ];
  });
}

const TOML_HEADER =
  /^\s*\[\s*mcp_servers\s*\.\s*(?:"([^"]+)"|'([^']+)'|([A-Za-z0-9_-]+))\s*\]\s*(?:#.*)?$/;
const TOML_ANY_HEADER = /^\s*\[/;

/** `[mcp_servers.<name>]` tables of a Codex `config.toml`; sub-tables such as `.env` are skipped. */
export function parseCodexMcpServers(toml: string): ReadonlyArray<Entry> {
  const entries: Array<{ name: string; url: boolean; command: boolean; enabled: boolean }> = [];
  let current: (typeof entries)[number] | null = null;
  for (const line of toml.split(/\r?\n/)) {
    if (TOML_ANY_HEADER.test(line)) {
      const match = TOML_HEADER.exec(line);
      const name = match?.[1] ?? match?.[2] ?? match?.[3];
      current = name === undefined ? null : { name, url: false, command: false, enabled: true };
      if (current) entries.push(current);
      continue;
    }
    if (current === null) continue;
    const key = /^\s*([A-Za-z_]+)\s*=\s*(.*?)\s*$/.exec(line);
    if (!key) continue;
    if (key[1] === "url") current.url = true;
    else if (key[1] === "command") current.command = true;
    else if (key[1] === "enabled" && key[2]!.startsWith("false")) current.enabled = false;
  }
  return entries.map((entry) => ({
    name: entry.name,
    transport: entry.url ? "http" : entry.command ? "stdio" : "unknown",
    enabled: entry.enabled,
  }));
}

export interface ReadProviderMcpServersInput {
  readonly homeDir: string;
  readonly cwd?: string | undefined;
  readonly env?: Readonly<Record<string, string | undefined>> | undefined;
}

/**
 * The MCP servers each provider CLI has configured, from the files it reads itself. Missing or
 * unreadable files give nothing, so a provider without a config simply has no servers. Commands,
 * URLs and environment are never returned.
 */
export async function readProviderMcpServers(
  input: ReadProviderMcpServersInput,
): Promise<ReadonlyArray<ProviderMcpServer>> {
  const { homeDir, cwd } = input;
  const env = input.env ?? {};
  const tag = (
    driver: ProviderDriverKind,
    scope: ProviderMcpServer["scope"],
    entries: ReadonlyArray<Entry>,
  ): ReadonlyArray<ProviderMcpServer> => entries.map((entry) => ({ ...entry, driver, scope }));

  const claudeDir = env.CLAUDE_CONFIG_DIR;
  const codexHome = env.CODEX_HOME ?? NodePath.join(homeDir, ".codex");
  const [claude, mcpJson, codex, cursorUser, cursorProject, antigravity, opencode] =
    await Promise.all([
      readJsonObject(NodePath.join(claudeDir ?? homeDir, ".claude.json")),
      cwd === undefined ? undefined : readJsonObject(NodePath.join(cwd, ".mcp.json")),
      readText(NodePath.join(codexHome, "config.toml")),
      readJsonObject(NodePath.join(homeDir, ".cursor", "mcp.json")),
      cwd === undefined ? undefined : readJsonObject(NodePath.join(cwd, ".cursor", "mcp.json")),
      readJsonObject(NodePath.join(homeDir, ".gemini", "config", "mcp_config.json")),
      readJsonObject(NodePath.join(homeDir, ".config", "opencode", "opencode.json")),
    ]);

  const claudeProject =
    cwd !== undefined && isRecord(claude?.projects) && isRecord(claude.projects[cwd])
      ? fromJsonMap(claude.projects[cwd].mcpServers)
      : [];
  return [
    ...tag(CLAUDE, "user", fromJsonMap(claude?.mcpServers)),
    ...tag(CLAUDE, "project", [...claudeProject, ...fromJsonMap(mcpJson?.mcpServers)]),
    ...tag(CODEX, "user", codex === undefined ? [] : parseCodexMcpServers(codex)),
    ...tag(CURSOR, "user", fromJsonMap(cursorUser?.mcpServers)),
    ...tag(CURSOR, "project", fromJsonMap(cursorProject?.mcpServers)),
    ...tag(ANTIGRAVITY, "user", fromJsonMap(antigravity?.mcpServers)),
    ...tag(OPENCODE, "user", fromJsonMap(opencode?.mcp)),
  ];
}
