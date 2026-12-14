// @effect-diagnostics nodeBuiltinImport:off - A local HTTP server stands in for Ocean's MCP endpoint.
import * as NodeHttp from "node:http";
import type * as NodeNet from "node:net";

import { assert, describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { ApiSettings } from "../settings.ts";
import { checkApiProviderStatus } from "./driver.ts";
import { startFakeServer, testPlatform } from "./fakeServer.testkit.ts";
import { McpClient } from "./mcpClient.ts";

const startMcpServer = async () => {
  const seen: Array<{ method: string; headers: NodeHttp.IncomingHttpHeaders }> = [];
  const server = NodeHttp.createServer((request, response) => {
    const chunks: Array<Buffer> = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      seen.push({ method: body.method, headers: request.headers });
      if (body.method === "notifications/initialized") {
        response.writeHead(202).end();
      } else if (body.method === "initialize") {
        response.writeHead(200, { "content-type": "application/json", "mcp-session-id": "s-1" });
        response.end(JSON.stringify({ jsonrpc: "2.0", id: body.id, result: {} }));
      } else if (body.method === "tools/list") {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(
          JSON.stringify({
            jsonrpc: "2.0",
            id: body.id,
            result: {
              tools: [
                { name: "tool_search", description: "Find tools", inputSchema: { type: "object" } },
              ],
            },
          }),
        );
      } else {
        // Answer calls as an event stream, as streamable HTTP servers may.
        response.writeHead(200, { "content-type": "text/event-stream" });
        response.end(
          `data: ${JSON.stringify({ jsonrpc: "2.0", method: "notifications/message" })}\n\n` +
            `data: ${JSON.stringify({ jsonrpc: "2.0", id: body.id, result: { content: [{ type: "text", text: `found ${body.params.arguments.q}` }] } })}\n\n`,
        );
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as NodeNet.AddressInfo;
  return {
    seen,
    endpoint: `http://127.0.0.1:${port}/mcp`,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
};

describe("McpClient", () => {
  it.live("initializes once, lists tools and reads a streamed tool result", () =>
    Effect.acquireUseRelease(
      Effect.promise(startMcpServer),
      (server) =>
        Effect.promise(async () => {
          const client = new McpClient({
            endpoint: server.endpoint,
            authorizationHeader: "Bearer thread-token",
            deferTools: true,
          });
          const signal = new AbortController().signal;
          const tools = await client.listTools(signal);
          assert.deepStrictEqual(
            tools.map((tool) => [tool.spec.name, tool.kind]),
            [["tool_search", "mcp"]],
          );
          const result = await tools[0]!.run(
            { q: "preview" },
            { cwd: ".", env: {}, signal, platform: testPlatform },
          );
          assert.deepStrictEqual(result, { content: "found preview", isError: false });
          assert.deepStrictEqual(
            server.seen.map((entry) => entry.method),
            ["initialize", "notifications/initialized", "tools/list", "tools/call"],
          );
          const last = server.seen.at(-1)!;
          assert.strictEqual(last.headers.authorization, "Bearer thread-token");
          assert.strictEqual(last.headers["mcp-session-id"], "s-1");
          assert.strictEqual(last.headers["ocean-tool-exposure"], "deferred");
        }),
      (server) => Effect.promise(server.close),
    ),
  );
});

const decodeSettings = Schema.decodeSync(ApiSettings);

describe("checkApiProviderStatus", () => {
  const settings = (overrides: Record<string, unknown>) =>
    decodeSettings({ preset: "custom", ...overrides });

  it.live("needs a key for hosted presets but not for local ones", () =>
    Effect.gen(function* () {
      const hosted = yield* checkApiProviderStatus(
        settings({ preset: "openai", models: [{ slug: "m" }] }),
        undefined,
      );
      assert.strictEqual(hosted.status, "error");
      assert.strictEqual(hosted.auth.status, "unauthenticated");
      const local = yield* checkApiProviderStatus(
        settings({ preset: "ollama", models: [{ slug: "llama" }] }),
        undefined,
      );
      assert.strictEqual(local.status, "ready");
      assert.deepStrictEqual(
        local.models.map((model) => model.slug),
        ["llama"],
      );
    }),
  );

  it.live(
    "merges the endpoint's model list after the typed-in models and never echoes the key",
    () =>
      Effect.acquireUseRelease(
        Effect.promise(() =>
          startFakeServer([
            { body: JSON.stringify({ data: [{ id: "typed" }, { id: "listed-a" }] }) },
            { status: 403, body: "denied sk-status-key-789" },
          ]),
        ),
        (server) =>
          Effect.gen(function* () {
            const base = {
              baseUrl: server.baseUrl,
              apiKey: "sk-status-key-789",
              fetchModels: true,
              models: [{ slug: "typed", contextWindow: 32_000 }],
            };
            const ok = yield* checkApiProviderStatus(settings(base), undefined);
            assert.deepStrictEqual(
              ok.models.map((model) => [model.slug, model.isCustom]),
              [
                ["typed", true],
                ["listed-a", false],
              ],
            );
            assert.strictEqual(
              server.requests[0]!.headers.authorization,
              "Bearer sk-status-key-789",
            );
            const denied = yield* checkApiProviderStatus(settings(base), undefined);
            assert.strictEqual(denied.status, "warning");
            assert.deepStrictEqual(
              denied.models.map((model) => model.slug),
              ["typed"],
            );
            expect(JSON.stringify(denied)).not.toContain("sk-status-key-789");
          }),
        (server) => Effect.promise(server.close),
      ),
  );
});
