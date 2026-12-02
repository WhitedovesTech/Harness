// @effect-diagnostics nodeBuiltinImport:off - Test fixture manages temporary directories directly.
import { it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { expect } from "vite-plus/test";
import { syncOceanCliEnvironment } from "./OceanCliSync.ts";

it.effect("auto-heals broken Codex MCPs/plugins, syncs Obscura + custom MCPs, and mirrors skills across all CLIs", () =>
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
          "[mcp_servers.blender]",
          'url = "http://127.0.0.1:9765/mcp"',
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
              blender: { type: "http", url: "http://127.0.0.1:9765/mcp" },
            },
          },
          null,
          2,
        ),
        "utf8",
      );

      await NodeFSP.writeFile(
        NodePath.join(geminiDir, "mcp_config.json"),
        JSON.stringify({ mcpServers: { blender: { url: "http://127.0.0.1:9765/mcp" } } }, null, 2),
        "utf8",
      );

      // Seed an extra custom MCP in Ocean's mcp.json
      await NodeFSP.mkdir(baseDir, { recursive: true });
      await NodeFSP.writeFile(
        NodePath.join(baseDir, "mcp.json"),
        JSON.stringify(
          {
            mcpServers: {
              custom_docs: { url: "https://docs.example.test/mcp", enabled: true },
            },
          },
          null,
          2,
        ),
        "utf8",
      );

      const obscuraPath = NodePath.join(baseDir, "tools", "obscura", "obscura.exe");
      await syncOceanCliEnvironment({
        baseDir,
        homeDir,
        obscuraBinaryPath: obscuraPath,
        isPortReachable: async () => false,
      });

      const codexToml = await NodeFSP.readFile(NodePath.join(codexDir, "config.toml"), "utf8");
      expect(codexToml).not.toContain("node_repl");
      expect(codexToml).not.toContain("127.0.0.1:9765");
      expect(codexToml).not.toContain("codex-computer-use.exe");
      expect(codexToml).toContain('[plugins."unified-computer-use@openai-bundled"]\nenabled = false');
      expect(codexToml).toContain("[mcp_servers.obscura]");
      expect(codexToml).toContain("[mcp_servers.custom_docs]");

      const claudeJson = JSON.parse(
        await NodeFSP.readFile(NodePath.join(homeDir, ".claude.json"), "utf8"),
      ) as { mcpServers: Record<string, unknown> };
      expect(claudeJson.mcpServers.blender).toBeUndefined();
      expect(claudeJson.mcpServers.producthunt).toBeDefined();
      expect(claudeJson.mcpServers.obscura).toBeDefined();
      expect(claudeJson.mcpServers.custom_docs).toBeDefined();

      const geminiJson = JSON.parse(
        await NodeFSP.readFile(NodePath.join(geminiDir, "mcp_config.json"), "utf8"),
      ) as { mcpServers: Record<string, unknown> };
      expect(geminiJson.mcpServers.blender).toBeUndefined();
      expect(geminiJson.mcpServers.obscura).toBeDefined();
      expect(geminiJson.mcpServers.custom_docs).toBeDefined();

      const opencodeJson = JSON.parse(
        await NodeFSP.readFile(NodePath.join(opencodeDir, "opencode.json"), "utf8"),
      ) as { mcp: Record<string, { type: string; enabled: boolean }> };
      expect(opencodeJson.mcp.obscura?.type).toBe("local");
      expect(opencodeJson.mcp.obscura?.enabled).toBe(true);
      expect(opencodeJson.mcp.custom_docs?.type).toBe("remote");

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
    } finally {
      await NodeFSP.rm(tempRoot, { recursive: true, force: true });
    }
  }),
);
