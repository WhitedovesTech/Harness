// @effect-diagnostics nodeBuiltinImport:off - Test fixture manages temporary directories directly.
import * as NodeServices from "@effect/platform-node/NodeServices";
import type { OceanMcpServerUpsertInput } from "@ocean/contracts";
import { it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import { expect } from "vite-plus/test";
import * as ServerConfig from "../config.ts";
import * as OceanCliSync from "./OceanCliSync.ts";
import * as OceanMcpServers from "./OceanMcpServers.ts";

function testLayer() {
  const syncCalls = { count: 0, retired: [] as string[][] };
  const layer = OceanMcpServers.layer.pipe(
    Layer.provideMerge(
      Layer.succeed(OceanCliSync.OceanCliSync, {
        syncNow: Effect.sync(() => {
          syncCalls.count += 1;
        }),
        retireServers: (names) =>
          Effect.sync(() => {
            syncCalls.count += 1;
            syncCalls.retired.push([...names]);
          }),
      }),
    ),
    Layer.provideMerge(
      ServerConfig.layerTest(process.cwd(), { prefix: "ocean-mcp-servers-test-" }),
    ),
    Layer.provide(NodeServices.layer),
  );
  return { layer, syncCalls };
}

const mcpJsonPath = (baseDir: string) => NodePath.join(baseDir, "mcp.json");

async function writeServers(baseDir: string, servers: Record<string, unknown>): Promise<void> {
  await NodeFSP.mkdir(baseDir, { recursive: true });
  await NodeFSP.writeFile(mcpJsonPath(baseDir), JSON.stringify({ mcpServers: servers }, null, 2));
}

async function readServers(baseDir: string): Promise<Record<string, Record<string, unknown>>> {
  const parsed = JSON.parse(await NodeFSP.readFile(mcpJsonPath(baseDir), "utf8")) as {
    mcpServers: Record<string, Record<string, unknown>>;
  };
  return parsed.mcpServers;
}

it.effect("lists servers without exposing environment values", () => {
  const { layer } = testLayer();
  return Effect.gen(function* () {
    const service = yield* OceanMcpServers.OceanMcpServers;
    const config = yield* ServerConfig.ServerConfig;
    yield* Effect.promise(() =>
      writeServers(config.baseDir, {
        docs: {
          command: "npx",
          args: ["-y", "docs-server"],
          env: { API_TOKEN: "super-secret-value" },
          enabled: true,
        },
        remote: { url: "https://mcp.example.test/mcp" },
        offline: { url: "http://127.0.0.1:1/mcp" },
        obscura: { command: "obscura", args: ["mcp"] },
      }),
    );

    const result = yield* service.list;
    const docs = result.servers.find((server) => server.name === "docs");
    expect(docs).toMatchObject({
      transport: "stdio",
      args: ["-y", "docs-server"],
      envKeys: ["API_TOKEN"],
      enabled: true,
      builtIn: false,
      status: "local",
    });
    expect(result.servers.find((server) => server.name === "remote")).toMatchObject({
      transport: "http",
      url: "https://mcp.example.test/mcp",
      status: "remote",
    });
    expect(result.servers.find((server) => server.name === "offline")).toMatchObject({
      transport: "http",
      url: "http://127.0.0.1:1/mcp",
      status: "offline",
    });
    expect(result.servers.find((server) => server.name === "obscura")).toMatchObject({
      builtIn: true,
      status: "local",
    });
    expect(JSON.stringify(result)).not.toContain("super-secret-value");
  }).pipe(Effect.provide(layer));
});

it.effect("upsert creates a server and keeps or clears environment values", () => {
  const { layer } = testLayer();
  return Effect.gen(function* () {
    const service = yield* OceanMcpServers.OceanMcpServers;
    const config = yield* ServerConfig.ServerConfig;

    yield* service.upsert({
      mode: "create",
      name: "docs",
      command: "npx",
      args: ["-y", "docs-server"],
      env: { API_TOKEN: "one" },
      enabled: true,
    });
    expect((yield* Effect.promise(() => readServers(config.baseDir))).docs).toMatchObject({
      command: "npx",
      args: ["-y", "docs-server"],
      env: { API_TOKEN: "one" },
      enabled: true,
    });

    yield* service.upsert({
      mode: "update",
      name: "docs",
      command: "npx",
      args: ["-y"],
      enabled: false,
    });
    expect((yield* Effect.promise(() => readServers(config.baseDir))).docs).toMatchObject({
      args: ["-y"],
      env: { API_TOKEN: "one" },
      enabled: false,
    });

    yield* service.upsert({ mode: "update", name: "docs", command: "npx", env: {}, enabled: true });
    expect((yield* Effect.promise(() => readServers(config.baseDir))).docs).not.toHaveProperty(
      "env",
    );
  }).pipe(Effect.provide(layer));
});

it.effect("lists and edits valid servers when one entry in mcp.json is malformed", () => {
  const { layer, syncCalls } = testLayer();
  return Effect.gen(function* () {
    const service = yield* OceanMcpServers.OceanMcpServers;
    const config = yield* ServerConfig.ServerConfig;
    yield* Effect.promise(() =>
      writeServers(config.baseDir, {
        broken: null,
        notAnObject: "docs",
        badArgs: { command: "node", args: "not-a-list" },
        docs: { url: "https://docs.test/mcp", enabled: true },
      }),
    );

    const listed = yield* service.list;
    expect(listed.servers.map((server) => server.name)).toEqual(["docs"]);

    yield* service.upsert({
      mode: "update",
      name: "docs",
      url: "https://docs.test/v2",
      enabled: true,
    });
    const after = yield* Effect.promise(() => readServers(config.baseDir));
    expect(after.docs).toMatchObject({ url: "https://docs.test/v2" });
    expect(after).toHaveProperty("broken", null);
    expect(after).toHaveProperty("notAnObject", "docs");
    expect(after).toHaveProperty("badArgs");
    expect(syncCalls.count).toBe(1);

    const removed = yield* service.remove({ name: "badArgs" });
    expect(removed.servers.map((server) => server.name)).toEqual(["docs"]);
  }).pipe(Effect.provide(layer));
});

it.effect("rejects invalid server input", () => {
  const { layer, syncCalls } = testLayer();
  return Effect.gen(function* () {
    const service = yield* OceanMcpServers.OceanMcpServers;
    const invalid: ReadonlyArray<Omit<OceanMcpServerUpsertInput, "mode">> = [
      { name: "has spaces", command: "node", enabled: true },
      { name: "both", url: "https://a.test", command: "node", enabled: true },
      { name: "neither", enabled: true },
      { name: "bad-url", url: "ftp://a.test", enabled: true },
      { name: "empty-command", command: "   ", enabled: true },
      {
        name: "too-many-args",
        command: "node",
        args: Array.from({ length: 65 }, () => "a"),
        enabled: true,
      },
      { name: "long-arg", command: "node", args: ["a".repeat(4097)], enabled: true },
      {
        name: "too-many-env",
        command: "node",
        env: Object.fromEntries(Array.from({ length: 65 }, (_, index) => [`K${index}`, "v"])),
        enabled: true,
      },
      { name: "bad-env", command: "node", env: { "BAD-KEY": "v" }, enabled: true },
    ];

    for (const input of invalid) {
      const error = yield* Effect.flip(service.upsert({ mode: "create", ...input }));
      expect(error._tag).toBe("OceanMcpServerError");
      expect(error.message.length).toBeGreaterThan(0);
    }
    expect(syncCalls.count).toBe(0);
  }).pipe(Effect.provide(layer));
});

it.effect("lets obscura be disabled but not edited or removed", () => {
  const { layer } = testLayer();
  return Effect.gen(function* () {
    const service = yield* OceanMcpServers.OceanMcpServers;
    const config = yield* ServerConfig.ServerConfig;
    yield* Effect.promise(() =>
      writeServers(config.baseDir, {
        obscura: { command: "C:\\tools\\obscura.exe", args: ["mcp", "--stealth"], enabled: true },
      }),
    );

    yield* service.upsert({ mode: "update", name: "obscura", enabled: false });
    expect((yield* Effect.promise(() => readServers(config.baseDir))).obscura).toEqual({
      command: "C:\\tools\\obscura.exe",
      args: ["mcp", "--stealth"],
      enabled: false,
    });

    const edit = yield* Effect.flip(
      service.upsert({ mode: "update", name: "obscura", url: "https://a.test", enabled: true }),
    );
    expect(edit._tag).toBe("OceanMcpServerError");
    const remove = yield* Effect.flip(service.remove({ name: "obscura" }));
    expect(remove._tag).toBe("OceanMcpServerError");
  }).pipe(Effect.provide(layer));
});

it.effect("creating a name that exists fails and never inherits its saved env", () => {
  const { layer } = testLayer();
  return Effect.gen(function* () {
    const service = yield* OceanMcpServers.OceanMcpServers;
    const config = yield* ServerConfig.ServerConfig;
    yield* service.upsert({
      mode: "create",
      name: "docs",
      command: "npx",
      args: ["-y"],
      env: { API_TOKEN: "one" },
      enabled: true,
    });

    const duplicate = yield* Effect.flip(
      service.upsert({ mode: "create", name: "docs", command: "node", enabled: true }),
    );
    expect(duplicate.message).toBe("A server named docs already exists.");
    expect((yield* Effect.promise(() => readServers(config.baseDir))).docs).toMatchObject({
      command: "npx",
      env: { API_TOKEN: "one" },
    });

    const ghost = yield* Effect.flip(
      service.upsert({ mode: "update", name: "ghost", command: "node", enabled: true }),
    );
    expect(ghost._tag).toBe("OceanMcpServerError");

    yield* service.remove({ name: "docs" });
    yield* service.upsert({ mode: "create", name: "docs", command: "node", enabled: true });
    expect((yield* Effect.promise(() => readServers(config.baseDir))).docs).not.toHaveProperty(
      "env",
    );
  }).pipe(Effect.provide(layer));
});

it.effect("removes a server and reports one that is missing", () => {
  const { layer } = testLayer();
  return Effect.gen(function* () {
    const service = yield* OceanMcpServers.OceanMcpServers;
    const config = yield* ServerConfig.ServerConfig;
    yield* Effect.promise(() =>
      writeServers(config.baseDir, {
        docs: { url: "https://docs.test/mcp" },
        other: { command: "node" },
      }),
    );

    const result = yield* service.remove({ name: "docs" });
    expect(result.servers.map((server) => server.name)).toEqual(["other"]);
    expect(yield* Effect.promise(() => readServers(config.baseDir))).not.toHaveProperty("docs");

    const missing = yield* Effect.flip(service.remove({ name: "docs" }));
    expect(missing._tag).toBe("OceanMcpServerError");
  }).pipe(Effect.provide(layer));
});

it.effect("hands a removed server's name to the CLI sync so its agent entries go too", () => {
  const { layer, syncCalls } = testLayer();
  return Effect.gen(function* () {
    const service = yield* OceanMcpServers.OceanMcpServers;
    const config = yield* ServerConfig.ServerConfig;
    yield* Effect.promise(() => writeServers(config.baseDir, { docs: { url: "https://d.test" } }));

    yield* service.remove({ name: "docs" });
    expect(syncCalls.retired).toEqual([["docs"]]);
  }).pipe(Effect.provide(layer));
});

it.effect("syncs CLI configs after each write, not after a read", () => {
  const { layer, syncCalls } = testLayer();
  return Effect.gen(function* () {
    const service = yield* OceanMcpServers.OceanMcpServers;
    yield* service.list;
    expect(syncCalls.count).toBe(0);

    yield* service.upsert({
      mode: "create",
      name: "docs",
      url: "https://docs.test/mcp",
      enabled: true,
    });
    expect(syncCalls.count).toBe(1);

    yield* service.remove({ name: "docs" });
    expect(syncCalls.count).toBe(2);
  }).pipe(Effect.provide(layer));
});
