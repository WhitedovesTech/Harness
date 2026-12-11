// @effect-diagnostics nodeBuiltinImport:off - Test fixture manages temporary directories directly.
import { it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { expect } from "vite-plus/test";

import { parseCodexMcpServers, readProviderMcpServers } from "./ProviderMcpServers.ts";

it("reads Codex tables, skipping their env sub-tables", () => {
  const servers = parseCodexMcpServers(
    [
      "model = 'x'",
      "[mcp_servers.docs]",
      'command = "npx"',
      "[mcp_servers.docs.env]",
      'TOKEN = "secret"',
      '[mcp_servers."remote one"]',
      'url = "https://example.test/mcp"',
      "[mcp_servers.off]",
      'command = "x"',
      "enabled = false",
      "[projects.foo]",
      'trust = "trusted"',
    ].join("\n"),
  );
  expect(servers).toEqual([
    { name: "docs", transport: "stdio", enabled: true },
    { name: "remote one", transport: "http", enabled: true },
    { name: "off", transport: "stdio", enabled: false },
  ]);
});

it.effect("reads each provider's own config and never returns commands or secrets", () =>
  Effect.promise(async () => {
    const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "ocean-mcp-list-"));
    try {
      const home = NodePath.join(root, "home");
      const cwd = NodePath.join(root, "work");
      await NodeFSP.mkdir(NodePath.join(home, ".codex"), { recursive: true });
      await NodeFSP.mkdir(cwd, { recursive: true });
      await NodeFSP.writeFile(
        NodePath.join(home, ".claude.json"),
        JSON.stringify({
          mcpServers: { github: { type: "http", url: "https://x.test", headers: { a: "SECRET" } } },
          projects: { [cwd]: { mcpServers: { local: { command: "node", args: ["SECRET"] } } } },
        }),
      );
      await NodeFSP.writeFile(
        NodePath.join(cwd, ".mcp.json"),
        JSON.stringify({ mcpServers: { shared: { command: "uvx", env: { K: "SECRET" } } } }),
      );
      await NodeFSP.writeFile(
        NodePath.join(home, ".codex", "config.toml"),
        '[mcp_servers.fs]\ncommand = "npx"\n',
      );

      const servers = await readProviderMcpServers({ homeDir: home, cwd });
      expect(servers.map((s) => [s.driver, s.scope, s.name, s.transport])).toEqual([
        ["claudeAgent", "user", "github", "http"],
        ["claudeAgent", "project", "local", "stdio"],
        ["claudeAgent", "project", "shared", "stdio"],
        ["codex", "user", "fs", "stdio"],
      ]);
      expect(JSON.stringify(servers)).not.toContain("SECRET");

      const withoutProject = await readProviderMcpServers({ homeDir: home });
      expect(withoutProject.filter((s) => s.scope === "project")).toEqual([]);
      expect(await readProviderMcpServers({ homeDir: NodePath.join(root, "none") })).toEqual([]);
    } finally {
      await NodeFSP.rm(root, { recursive: true, force: true });
    }
  }),
);
