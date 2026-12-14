// @effect-diagnostics nodeBuiltinImport:off - Test fixture manages temporary directories directly.
import { it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { expect } from "vite-plus/test";
import {
  makeCliSyncWriteTracker,
  offlineSetNeedsSync,
  syncOceanCliEnvironment,
  writeTextAtomicIfUnchanged,
} from "./OceanCliSync.ts";

it.effect("auto-heals MCP configs and mirrors skills across CLIs", () =>
  Effect.promise(async () => {
    const tempRoot = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "ocean-cli-sync-"));
    try {
      const baseDir = NodePath.join(tempRoot, ".ocean");
      const homeDir = NodePath.join(tempRoot, "home");
      const codexDir = NodePath.join(homeDir, ".codex");
      const claudeSkillDir = NodePath.join(homeDir, ".claude", "skills", "sentry-cli");
      const codexSkillDir = NodePath.join(codexDir, "skills", "reverse-engineer-anything");
      const geminiDir = NodePath.join(homeDir, ".gemini", "config");
      const opencodeDir = NodePath.join(homeDir, ".config", "opencode");

      await NodeFSP.mkdir(codexDir, { recursive: true });
      await NodeFSP.mkdir(claudeSkillDir, { recursive: true });
      await NodeFSP.mkdir(codexSkillDir, { recursive: true });
      await NodeFSP.mkdir(geminiDir, { recursive: true });
      await NodeFSP.mkdir(opencodeDir, { recursive: true });

      await NodeFSP.writeFile(NodePath.join(claudeSkillDir, "SKILL.md"), "# Sentry CLI\n", "utf8");
      await NodeFSP.writeFile(NodePath.join(codexSkillDir, "SKILL.md"), "# Reverse\n", "utf8");

      await NodeFSP.writeFile(
        NodePath.join(codexDir, "config.toml"),
        [
          'model = "gpt-6.2-sol"',
          'notify = [ "C:\\\\Program Files\\\\WindowsApps\\\\OpenAI.Codex_26.1120.6357.0_x64__2p2nqsd0c76g0\\\\app\\\\resources\\\\cua_node\\\\bin\\\\node_modules\\\\@oai\\\\sky\\\\bin\\\\windows\\\\codex-computer-use.exe", "turn-ended" ]',
          "",
          '[plugins."unified-computer-use@openai-bundled"]',
          "enabled = true",
          "",
          "[mcp_servers.node_repl]",
          "args = []",
          'command = "C:\\\\Program Files\\\\WindowsApps\\\\OpenAI.Codex_26.1120.6357.0_x64__2p2nqsd0c76g0\\\\app\\\\resources\\\\cua_node\\\\bin\\\\node_repl.exe"',
          "",
          "[mcp_servers.node_repl.env]",
          'CODEX_HOME = "C:\\\\Users\\\\Admin\\\\.codex"',
          "",
          "[mcp_servers.figma]",
          'url = "http://127.0.0.1:3845/mcp"',
          "",
        ].join("\n"),
        "utf8",
      );

      await NodeFSP.writeFile(
        NodePath.join(homeDir, ".claude.json"),
        JSON.stringify(
          {
            mcpServers: {
              producthunt: { type: "http", url: "https://mcp.producthunt.com/mcp" },
              figma: { type: "http", url: "http://127.0.0.1:3845/mcp" },
            },
          },
          null,
          2,
        ),
        "utf8",
      );

      await NodeFSP.writeFile(
        NodePath.join(geminiDir, "mcp_config.json"),
        JSON.stringify({ mcpServers: { figma: { url: "http://127.0.0.1:3845/mcp" } } }, null, 2),
        "utf8",
      );

      await NodeFSP.writeFile(
        NodePath.join(opencodeDir, "opencode.json"),
        JSON.stringify(
          { mcp: { figma: { type: "remote", url: "http://127.0.0.1:3845/mcp", enabled: true } } },
          null,
          2,
        ),
        "utf8",
      );

      // Seed an extra custom MCP and an unreachable local app in Ocean's mcp.json
      await NodeFSP.mkdir(baseDir, { recursive: true });
      await NodeFSP.writeFile(
        NodePath.join(baseDir, "mcp.json"),
        JSON.stringify(
          {
            mcpServers: {
              custom_docs: { url: "https://docs.example.test/mcp", enabled: true },
              figma: { url: "http://127.0.0.1:3845/mcp" },
            },
          },
          null,
          2,
        ),
        "utf8",
      );

      const obscuraPath = NodePath.join(baseDir, "tools", "obscura", "obscura.exe");
      const writes = makeCliSyncWriteTracker();
      const input = {
        baseDir,
        homeDir,
        obscuraBinaryPath: obscuraPath,
        isPortReachable: async () => false,
        recordWrite: writes.recordWrite,
      };
      await syncOceanCliEnvironment(input);

      const codexToml = await NodeFSP.readFile(NodePath.join(codexDir, "config.toml"), "utf8");
      expect(codexToml).not.toContain("node_repl");
      expect(codexToml).not.toContain("127.0.0.1:3845");
      expect(codexToml).not.toContain("codex-computer-use.exe");
      expect(codexToml).toContain(
        '[plugins."unified-computer-use@openai-bundled"]\nenabled = false',
      );
      expect(codexToml).toContain("[mcp_servers.obscura]");
      expect(codexToml).toContain("[mcp_servers.custom_docs]");

      const claudeJson = JSON.parse(
        await NodeFSP.readFile(NodePath.join(homeDir, ".claude.json"), "utf8"),
      ) as { mcpServers: Record<string, unknown> };
      expect(claudeJson.mcpServers.figma).toBeUndefined();
      expect(claudeJson.mcpServers.producthunt).toBeDefined();
      expect(claudeJson.mcpServers.obscura).toBeDefined();
      expect(claudeJson.mcpServers.custom_docs).toBeDefined();

      const geminiJson = JSON.parse(
        await NodeFSP.readFile(NodePath.join(geminiDir, "mcp_config.json"), "utf8"),
      ) as { mcpServers: Record<string, unknown> };
      expect(geminiJson.mcpServers.figma).toBeUndefined();
      expect(geminiJson.mcpServers.obscura).toBeDefined();
      expect(geminiJson.mcpServers.custom_docs).toBeDefined();

      const opencodeJson = JSON.parse(
        await NodeFSP.readFile(NodePath.join(opencodeDir, "opencode.json"), "utf8"),
      ) as { mcp: Record<string, { type: string; enabled: boolean }> };
      expect(opencodeJson.mcp.figma).toBeUndefined();
      expect(opencodeJson.mcp.obscura?.type).toBe("local");
      expect(opencodeJson.mcp.obscura?.enabled).toBe(true);
      expect(opencodeJson.mcp.custom_docs?.type).toBe("remote");

      const oceanMcp = JSON.parse(
        await NodeFSP.readFile(NodePath.join(baseDir, "mcp.json"), "utf8"),
      ) as { mcpServers: Record<string, unknown> };
      expect(oceanMcp.mcpServers.figma).toEqual({ url: "http://127.0.0.1:3845/mcp" });

      // Both skills are mirrored into all 4 CLI skills directories.
      for (const cliSkills of [
        NodePath.join(codexDir, "skills"),
        NodePath.join(homeDir, ".claude", "skills"),
        NodePath.join(geminiDir, "skills"),
        NodePath.join(opencodeDir, "skills"),
      ]) {
        const sentry = await NodeFSP.readFile(
          NodePath.join(cliSkills, "sentry-cli", "SKILL.md"),
          "utf8",
        );
        const reverse = await NodeFSP.readFile(
          NodePath.join(cliSkills, "reverse-engineer-anything", "SKILL.md"),
          "utf8",
        );
        expect(sentry).toContain("Sentry CLI");
        expect(reverse).toContain("Reverse");
      }

      const mcpFile = NodePath.join(baseDir, "mcp.json");
      const canonicalSkill = NodePath.join(baseDir, "skills", "sentry-cli");
      expect(await writes.hasExternalChange([mcpFile, canonicalSkill])).toBe(false);
      await NodeFSP.appendFile(mcpFile, "\n");
      expect(await writes.hasExternalChange([mcpFile])).toBe(true);
      await NodeFSP.rename(canonicalSkill, NodePath.join(baseDir, "skills", "renamed"));
      expect(await writes.hasExternalChange([canonicalSkill])).toBe(true);

      const configs = [
        NodePath.join(codexDir, "config.toml"),
        NodePath.join(homeDir, ".claude.json"),
        NodePath.join(geminiDir, "mcp_config.json"),
        NodePath.join(opencodeDir, "opencode.json"),
      ];
      const sentinel = Date.parse("2000-01-01T00:00:00Z") / 1_000;
      for (const config of configs) await NodeFSP.utimes(config, sentinel, sentinel);
      await syncOceanCliEnvironment(input);
      for (const config of configs) {
        expect((await NodeFSP.stat(config)).mtimeMs).toBe(sentinel * 1_000);
      }
    } finally {
      await NodeFSP.rm(tempRoot, { recursive: true, force: true });
    }
  }),
);

it.effect("seeds bundled skills, upgrades untouched copies, and preserves edits and removals", () =>
  Effect.promise(async () => {
    const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "ocean-bundled-skills-"));
    try {
      const baseDir = NodePath.join(root, "ocean");
      const homeDir = NodePath.join(root, "home");
      const bundle = NodePath.join(root, "bundle");
      const canonical = NodePath.join(baseDir, "skills");
      const mirror = NodePath.join(homeDir, ".codex", "skills");
      const names = ["upgrade", "edited", "removed", "existing"];
      const bundledFile = (name: string) => NodePath.join(bundle, name, "SKILL.md");
      const writeBundle = async (content: string, timestamp: string) => {
        const mtime = Date.parse(timestamp) / 1_000;
        for (const name of names) {
          await NodeFSP.mkdir(NodePath.dirname(bundledFile(name)), { recursive: true });
          await NodeFSP.writeFile(bundledFile(name), content);
          await NodeFSP.utimes(bundledFile(name), mtime, mtime);
        }
      };
      const skill = (dir: string, name: string) => NodePath.join(dir, name, "SKILL.md");
      const input = {
        baseDir,
        homeDir,
        bundledSkillsDir: bundle,
        obscuraBinaryPath: null,
        isPortReachable: async () => false,
      };
      await writeBundle("v1", "2025-01-01T00:00:00Z");
      await NodeFSP.mkdir(NodePath.join(canonical, "existing"), { recursive: true });
      await NodeFSP.writeFile(skill(canonical, "existing"), "My existing skill");
      await syncOceanCliEnvironment(input);
      expect(await NodeFSP.readFile(skill(canonical, "upgrade"), "utf8")).toBe("v1");
      expect(await NodeFSP.readFile(skill(mirror, "upgrade"), "utf8")).toBe("v1");

      await NodeFSP.writeFile(skill(canonical, "edited"), "My edit");
      await NodeFSP.writeFile(skill(mirror, "edited"), "My Codex edit");
      await NodeFSP.rm(NodePath.join(canonical, "removed"), { recursive: true });
      await writeBundle("v2", "2025-02-01T00:00:00Z");
      await syncOceanCliEnvironment(input);
      expect(await NodeFSP.readFile(skill(canonical, "upgrade"), "utf8")).toBe("v2");
      expect(await NodeFSP.readFile(skill(mirror, "upgrade"), "utf8")).toBe("v2");
      expect(await NodeFSP.readFile(skill(canonical, "edited"), "utf8")).toBe("My edit");
      expect(await NodeFSP.readFile(skill(mirror, "edited"), "utf8")).toBe("My Codex edit");
      expect(await NodeFSP.readFile(skill(canonical, "existing"), "utf8")).toBe(
        "My existing skill",
      );
      expect(await NodeFSP.readdir(canonical)).not.toContain("removed");
      expect(await NodeFSP.readdir(mirror)).not.toContain("removed");

      await writeBundle("older", "2025-01-01T00:00:00Z");
      await syncOceanCliEnvironment(input);
      expect(await NodeFSP.readFile(skill(canonical, "upgrade"), "utf8")).toBe("v2");
      expect(await NodeFSP.readdir(canonical)).not.toContain("removed");
    } finally {
      await NodeFSP.rm(root, { recursive: true, force: true });
    }
  }),
);

it.effect("leaves malformed JSON configs untouched and reports them", () =>
  Effect.promise(async () => {
    const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "ocean-cli-sync-bad-json-"));
    try {
      const baseDir = NodePath.join(root, ".ocean");
      const homeDir = NodePath.join(root, "home");
      const files = [
        NodePath.join(homeDir, ".claude.json"),
        NodePath.join(homeDir, ".gemini", "config", "mcp_config.json"),
        NodePath.join(homeDir, ".config", "opencode", "opencode.json"),
        NodePath.join(baseDir, "mcp.json"),
      ];
      const partial = '{"projects": {"a": 1}, "mcpServers": {"keep": {"url": "https://x.test"';
      for (const file of files) {
        await NodeFSP.mkdir(NodePath.dirname(file), { recursive: true });
        await NodeFSP.writeFile(file, partial, "utf8");
      }

      const { warnings } = await syncOceanCliEnvironment({
        baseDir,
        homeDir,
        obscuraBinaryPath: NodePath.join(baseDir, "obscura.exe"),
        isPortReachable: async () => false,
      });

      for (const file of files) {
        expect(await NodeFSP.readFile(file, "utf8")).toBe(partial);
        expect(warnings.some((warning) => warning.includes(file))).toBe(true);
      }
      expect((await NodeFSP.readdir(NodePath.dirname(files[0]!))).sort()).not.toContainEqual(
        expect.stringMatching(/\.tmp$/),
      );
    } finally {
      await NodeFSP.rm(root, { recursive: true, force: true });
    }
  }),
);

it.effect("does not overwrite a file that changed after it was read", () =>
  Effect.promise(async () => {
    const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "ocean-cli-sync-race-"));
    try {
      const file = NodePath.join(root, "config.json");
      await NodeFSP.writeFile(file, "changed by the CLI", "utf8");
      const warnings: string[] = [];
      const written = await writeTextAtomicIfUnchanged(file, "ours", "what we read", (message) =>
        warnings.push(message),
      );
      expect(written).toBe(false);
      expect(warnings).toHaveLength(1);
      expect(await NodeFSP.readFile(file, "utf8")).toBe("changed by the CLI");
      expect(await NodeFSP.readdir(root)).toEqual(["config.json"]);

      expect(await writeTextAtomicIfUnchanged(file, "ours", "changed by the CLI", () => {})).toBe(
        true,
      );
      expect(await NodeFSP.readFile(file, "utf8")).toBe("ours");
    } finally {
      await NodeFSP.rm(root, { recursive: true, force: true });
    }
  }),
);

it.effect("keeps valid Codex config when cleaning stale entries", () =>
  Effect.promise(async () => {
    const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "ocean-cli-sync-toml-"));
    try {
      const baseDir = NodePath.join(root, ".ocean");
      const homeDir = NodePath.join(root, "home");
      const configPath = NodePath.join(homeDir, ".codex", "config.toml");
      await NodeFSP.mkdir(NodePath.dirname(configPath), { recursive: true });
      await NodeFSP.mkdir(baseDir, { recursive: true });
      await NodeFSP.writeFile(
        NodePath.join(baseDir, "mcp.json"),
        JSON.stringify({ mcpServers: { custom_docs: { url: "https://docs.example.test/mcp" } } }),
        "utf8",
      );
      const staleNodeRepl = String.raw`C:\Program Files\WindowsApps\OpenAI.Codex_0.0.0.0_x64__missing\node_repl.exe`;
      const seed = (nodeReplCommand: string) =>
        [
          'model = "kept"',
          "",
          "[mcp_servers.node_repl] # managed by something else",
          `command = ${JSON.stringify(nodeReplCommand)}`,
          "",
          "[mcp_servers.node_repl.env] # env",
          'A = "1"',
          "",
          "[mcp_servers.custom_docs] # old entry",
          'url = "https://old.example.test"',
          "",
          "[[projects]]",
          'path = "/keep/me"',
          "",
          "[[mcp_servers.custom_docs.extra]]",
          'x = "gone with the managed tree"',
          "",
          "[tools]",
          "web_search = true",
          "",
        ].join("\n");
      const input = {
        baseDir,
        homeDir,
        obscuraBinaryPath: null,
        isPortReachable: async () => false,
      };

      await NodeFSP.writeFile(configPath, seed("node"), "utf8");
      await syncOceanCliEnvironment(input);
      const kept = await NodeFSP.readFile(configPath, "utf8");
      expect(kept).toContain("[mcp_servers.node_repl] # managed by something else");
      expect(kept).toContain('command = "node"');
      expect(kept).toContain("[mcp_servers.node_repl.env] # env");
      expect(kept).toContain('model = "kept"');
      expect(kept).toContain('[[projects]]\npath = "/keep/me"');
      expect(kept).toContain("[tools]\nweb_search = true");
      expect(kept).not.toContain("old.example.test");
      expect(kept).not.toContain("gone with the managed tree");
      expect(kept.match(/\[mcp_servers\.custom_docs\]/g)).toHaveLength(1);

      await NodeFSP.writeFile(configPath, seed(staleNodeRepl), "utf8");
      await syncOceanCliEnvironment(input);
      const cleaned = await NodeFSP.readFile(configPath, "utf8");
      expect(cleaned).not.toContain("node_repl");
      expect(cleaned).toContain('[[projects]]\npath = "/keep/me"');
      expect(cleaned).toContain("[tools]\nweb_search = true");
    } finally {
      await NodeFSP.rm(root, { recursive: true, force: true });
    }
  }),
);

it.effect("omits an unreachable local MCP server and writes it once it answers", () =>
  Effect.promise(async () => {
    const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "ocean-local-mcp-"));
    try {
      const baseDir = NodePath.join(root, ".ocean");
      const homeDir = NodePath.join(root, "home");
      const codexConfig = NodePath.join(homeDir, ".codex", "config.toml");
      const claudeConfig = NodePath.join(homeDir, ".claude.json");
      const geminiConfig = NodePath.join(homeDir, ".gemini", "config", "mcp_config.json");
      const opencodeConfig = NodePath.join(homeDir, ".config", "opencode", "opencode.json");
      const figmaUrl = "http://127.0.0.1:3845/mcp";
      await NodeFSP.mkdir(NodePath.dirname(codexConfig), { recursive: true });
      await NodeFSP.mkdir(NodePath.dirname(geminiConfig), { recursive: true });
      await NodeFSP.mkdir(NodePath.dirname(opencodeConfig), { recursive: true });
      await NodeFSP.mkdir(baseDir, { recursive: true });
      await NodeFSP.writeFile(codexConfig, 'model = "kept"\n', "utf8");
      await NodeFSP.writeFile(claudeConfig, "{}\n", "utf8");
      const mcpFile = NodePath.join(baseDir, "mcp.json");
      await NodeFSP.writeFile(
        mcpFile,
        JSON.stringify({ mcpServers: { figma: { url: figmaUrl } } }, null, 2),
        "utf8",
      );

      let online = false;
      const input = {
        baseDir,
        homeDir,
        obscuraBinaryPath: null,
        isPortReachable: async () => online,
      };
      const readConfigs = async () => ({
        codex: await NodeFSP.readFile(codexConfig, "utf8"),
        claude: JSON.parse(await NodeFSP.readFile(claudeConfig, "utf8")) as {
          mcpServers: Record<string, unknown>;
        },
        gemini: JSON.parse(await NodeFSP.readFile(geminiConfig, "utf8")) as {
          mcpServers: Record<string, unknown>;
        },
        opencode: JSON.parse(await NodeFSP.readFile(opencodeConfig, "utf8")) as {
          mcp: Record<string, unknown>;
        },
      });

      await syncOceanCliEnvironment(input);
      const offlineConfigs = await readConfigs();
      expect(offlineConfigs.codex).not.toContain("127.0.0.1:3845");
      expect(offlineConfigs.claude.mcpServers.figma).toBeUndefined();
      expect(offlineConfigs.gemini.mcpServers.figma).toBeUndefined();
      expect(offlineConfigs.opencode.mcp.figma).toBeUndefined();
      const keptMcp = JSON.parse(await NodeFSP.readFile(mcpFile, "utf8")) as {
        mcpServers: Record<string, unknown>;
      };
      expect(keptMcp.mcpServers.figma).toEqual({ url: figmaUrl });

      online = true;
      await syncOceanCliEnvironment(input);
      const onlineConfigs = await readConfigs();
      expect(onlineConfigs.codex).toContain("[mcp_servers.figma]");
      expect(onlineConfigs.codex).toContain(figmaUrl);
      expect(onlineConfigs.claude.mcpServers.figma).toEqual({ type: "http", url: figmaUrl });
      expect(onlineConfigs.gemini.mcpServers.figma).toEqual({ url: figmaUrl });
      expect(onlineConfigs.opencode.mcp.figma).toEqual({
        type: "remote",
        url: figmaUrl,
        enabled: true,
      });
    } finally {
      await NodeFSP.rm(root, { recursive: true, force: true });
    }
  }),
);

it.effect("probes only loopback URL servers, never remote or stdio ones", () =>
  Effect.promise(async () => {
    const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "ocean-local-probe-"));
    try {
      const baseDir = NodePath.join(root, ".ocean");
      const homeDir = NodePath.join(root, "home");
      const claudeConfig = NodePath.join(homeDir, ".claude.json");
      await NodeFSP.mkdir(baseDir, { recursive: true });
      await NodeFSP.mkdir(homeDir, { recursive: true });
      await NodeFSP.writeFile(claudeConfig, "{}\n", "utf8");
      await NodeFSP.writeFile(
        NodePath.join(baseDir, "mcp.json"),
        JSON.stringify({
          mcpServers: {
            remote: { url: "https://mcp.example.test/mcp" },
            loopback: { url: "http://[::1]:3845/mcp" },
            local: { command: "npx", args: ["serve"] },
          },
        }),
        "utf8",
      );

      const probes: Array<[string, number]> = [];
      await syncOceanCliEnvironment({
        baseDir,
        homeDir,
        obscuraBinaryPath: null,
        isPortReachable: async (host, port) => {
          probes.push([host, port]);
          return false;
        },
      });

      expect(probes).toEqual([["::1", 3845]]);
      const claude = JSON.parse(await NodeFSP.readFile(claudeConfig, "utf8")) as {
        mcpServers: Record<string, unknown>;
      };
      expect(claude.mcpServers.remote).toEqual({
        type: "http",
        url: "https://mcp.example.test/mcp",
      });
      expect(claude.mcpServers.local).toEqual({ type: "stdio", command: "npx", args: ["serve"] });
      expect(claude.mcpServers.loopback).toBeUndefined();
    } finally {
      await NodeFSP.rm(root, { recursive: true, force: true });
    }
  }),
);

it.effect("strips a removed server and its env from every agent config, keeping user entries", () =>
  Effect.promise(async () => {
    const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "ocean-cli-sync-remove-"));
    try {
      const baseDir = NodePath.join(root, ".ocean");
      const homeDir = NodePath.join(root, "home");
      const codexConfig = NodePath.join(homeDir, ".codex", "config.toml");
      const claudeConfig = NodePath.join(homeDir, ".claude.json");
      const geminiConfig = NodePath.join(homeDir, ".gemini", "config", "mcp_config.json");
      const opencodeConfig = NodePath.join(homeDir, ".config", "opencode", "opencode.json");
      await NodeFSP.mkdir(NodePath.dirname(codexConfig), { recursive: true });
      await NodeFSP.mkdir(NodePath.dirname(geminiConfig), { recursive: true });
      await NodeFSP.mkdir(NodePath.dirname(opencodeConfig), { recursive: true });
      await NodeFSP.mkdir(baseDir, { recursive: true });
      await NodeFSP.writeFile(codexConfig, 'model = "kept"\n', "utf8");
      await NodeFSP.writeFile(
        claudeConfig,
        JSON.stringify({ mcpServers: { mine: { type: "stdio", command: "mine" } } }),
        "utf8",
      );
      await NodeFSP.writeFile(geminiConfig, "{}\n", "utf8");
      await NodeFSP.writeFile(opencodeConfig, "{}\n", "utf8");

      const mcpFile = NodePath.join(baseDir, "mcp.json");
      const withDocs = {
        docs: { command: "npx", args: ["docs"], env: { API_TOKEN: "secret" }, enabled: true },
        other: { url: "https://other.example.test/mcp", enabled: true },
      };
      await NodeFSP.writeFile(mcpFile, JSON.stringify({ mcpServers: withDocs }), "utf8");
      const input = {
        baseDir,
        homeDir,
        obscuraBinaryPath: null,
        isPortReachable: async () => false,
      };
      await syncOceanCliEnvironment(input);
      expect(await NodeFSP.readFile(codexConfig, "utf8")).toContain("[mcp_servers.docs.env]");
      expect(
        JSON.parse(await NodeFSP.readFile(claudeConfig, "utf8")).mcpServers.docs,
      ).toBeDefined();

      const { docs: _removed, ...rest } = withDocs;
      await NodeFSP.writeFile(mcpFile, JSON.stringify({ mcpServers: rest }), "utf8");
      await syncOceanCliEnvironment({ ...input, retiredServers: ["docs"] });

      const codex = await NodeFSP.readFile(codexConfig, "utf8");
      expect(codex).not.toContain("docs");
      expect(codex).not.toContain("API_TOKEN");
      expect(codex).toContain('model = "kept"');
      expect(codex).toContain("[mcp_servers.other]");
      const claude = JSON.parse(await NodeFSP.readFile(claudeConfig, "utf8")) as {
        mcpServers: Record<string, unknown>;
      };
      expect(claude.mcpServers.docs).toBeUndefined();
      expect(claude.mcpServers.mine).toEqual({ type: "stdio", command: "mine" });
      expect(claude.mcpServers.other).toBeDefined();
      const gemini = JSON.parse(await NodeFSP.readFile(geminiConfig, "utf8")) as {
        mcpServers: Record<string, unknown>;
      };
      expect(gemini.mcpServers.docs).toBeUndefined();
      const opencode = JSON.parse(await NodeFSP.readFile(opencodeConfig, "utf8")) as {
        mcp: Record<string, unknown>;
      };
      expect(opencode.mcp.docs).toBeUndefined();
      expect(opencode.mcp.other).toBeDefined();
    } finally {
      await NodeFSP.rm(root, { recursive: true, force: true });
    }
  }),
);

it("keeps asking for a re-sync until a sync has applied the current offline set", () => {
  const offline = new Set(["figma"]);
  // The first sync failed, so nothing is applied; each probe keeps asking for a sync.
  expect(offlineSetNeedsSync(undefined, offline)).toBe(true);
  expect(offlineSetNeedsSync(undefined, offline)).toBe(true);
  // Once a sync applies the set, an unchanged probe needs nothing.
  expect(offlineSetNeedsSync(offline, new Set(["figma"]))).toBe(false);
  expect(offlineSetNeedsSync(offline, new Set())).toBe(true);
});

it.effect("syncs valid servers past a malformed entry and leaves that entry in mcp.json", () =>
  Effect.promise(async () => {
    const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "ocean-cli-sync-malformed-"));
    try {
      const baseDir = NodePath.join(root, ".ocean");
      const homeDir = NodePath.join(root, "home");
      const claudeConfig = NodePath.join(homeDir, ".claude.json");
      await NodeFSP.mkdir(baseDir, { recursive: true });
      await NodeFSP.mkdir(homeDir, { recursive: true });
      await NodeFSP.writeFile(claudeConfig, "{}\n", "utf8");
      const mcpFile = NodePath.join(baseDir, "mcp.json");
      const original = JSON.stringify(
        {
          mcpServers: {
            broken: null,
            notAnObject: 5,
            good: { url: "https://good.example.test/mcp", enabled: true },
          },
        },
        null,
        2,
      );
      await NodeFSP.writeFile(mcpFile, `${original}\n`, "utf8");

      const { warnings } = await syncOceanCliEnvironment({
        baseDir,
        homeDir,
        obscuraBinaryPath: null,
        isPortReachable: async () => false,
      });

      const claude = JSON.parse(await NodeFSP.readFile(claudeConfig, "utf8")) as {
        mcpServers: Record<string, unknown>;
      };
      expect(claude.mcpServers.good).toEqual({
        type: "http",
        url: "https://good.example.test/mcp",
      });
      expect(claude.mcpServers).not.toHaveProperty("broken");
      expect(await NodeFSP.readFile(mcpFile, "utf8")).toBe(`${original}\n`);
      expect(warnings.some((warning) => warning.includes('"broken"'))).toBe(true);
      expect(warnings.some((warning) => warning.includes('"notAnObject"'))).toBe(true);
    } finally {
      await NodeFSP.rm(root, { recursive: true, force: true });
    }
  }),
);
