// @effect-diagnostics-next-line nodeBuiltinImport:off -- Send request targets exactly as written, without URL normalization.
import * as NodeHttp from "node:http";
import * as NodePlatformCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { it } from "@effect/vitest";
import * as HostProcess from "@ocean/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type * as NetAddress from "effect/net/NetAddress";
import { HttpRouter, HttpServer, HttpServerResponse } from "effect/http";
import { expect } from "vite-plus/test";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import * as ServerHttp from "../http.ts";
import * as Account from "./Account.ts";
import * as AccountHttp from "./http.ts";

const accountLayer = Account.layer.pipe(
  Layer.provideMerge(
    ServerSecretStore.layer.pipe(
      Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "ocean-gate-test-" })),
      Layer.provide(Layer.mergeAll(NodeServices.layer, NodePlatformCrypto.layer)),
    ),
  ),
  Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "ocean-gate-test-" })),
  Layer.provideMerge(Layer.succeed(HostProcess.Platform, "linux")),
  Layer.provideMerge(NodeServices.layer),
);

const raw = (
  port: number,
  method: string,
  target: string,
  headers: NodeHttp.OutgoingHttpHeaders = {},
) =>
  new Promise<{ status: number; body: string; headers: NodeHttp.IncomingHttpHeaders }>(
    (resolve, reject) => {
      const request = NodeHttp.request(
        { host: "127.0.0.1", port, method, path: target, headers },
        (res) => {
          const chunks: Buffer[] = [];
          res.on("data", (chunk: Buffer) => chunks.push(chunk));
          res.on("end", () =>
            resolve({
              status: res.statusCode ?? 0,
              body: Buffer.concat(chunks).toString("utf8"),
              headers: res.headers,
            }),
          );
        },
      );
      request.on("error", reject);
      request.end();
    },
  );

const text = (body: string) => HttpServerResponse.text(body);

it.live("signed-out hosts refuse every workspace route, however the path is written", () =>
  Effect.gen(function* () {
    const routes = Layer.mergeAll(
      HttpRouter.add("GET", "/api/auth/session", text("session")),
      HttpRouter.add("GET", "/api/projects", text("projects")),
      HttpRouter.add("POST", "/api/projects/mutate", text("mutate")),
      HttpRouter.add("GET", "/api/guest/:id", text("guest")),
      HttpRouter.add("*", "/api/device-hub/*", text("hub")),
      HttpRouter.add("GET", "/ws", text("ws")),
      HttpRouter.add("GET", "/ws/voice", text("voice")),
      HttpRouter.add("POST", "/mcp", text("mcp")),
      HttpRouter.add("GET", "/mcp/*", text("mcp-sub")),
      HttpRouter.add("POST", "/oauth/mcp/token", text("oauth-token")),
      HttpRouter.add("GET", "/.well-known/oauth-protected-resource/mcp", text("well-known")),
      HttpRouter.add("GET", "/ocean-private-route", text("private")),
      HttpRouter.add("GET", "*", text("static")),
    ).pipe(
      // Same order as server.ts: the browser CORS layer answers preflights ahead of the gate.
      Layer.provide(AccountHttp.layerGate),
      Layer.provide(ServerHttp.layerBrowserApiCors),
    );
    yield* Layer.build(
      HttpRouter.serve(routes, { disableLogger: true, disableListenLog: true }).pipe(
        Layer.provideMerge(accountLayer),
      ),
    );
    const server = yield* HttpServer.HttpServer;
    const { port } = server.address as NetAddress.InetAddress;

    const gatedTargets: Array<[string, string]> = [
      ["GET", "/api/projects"],
      ["GET", "/api/projects?x=1"],
      ["GET", "/API/projects"],
      ["GET", "/%61pi/projects"],
      ["GET", "/api%2Fprojects"],
      ["GET", "//api/projects"],
      ["GET", "/./api/projects"],
      ["GET", "/api/./projects"],
      ["GET", "/api//projects"],
      ["GET", "/static/../api/projects"],
      ["GET", "/api/projects/"],
      ["GET", "/api/guest/abc"],
      ["POST", "/api/projects/mutate"],
      ["DELETE", "/api/device-hub/anything"],
      ["OPTIONS", "/api/device-hub/anything"],
      ["PATCH", "/api/device-hub/anything"],
      ["GET", "/ws"],
      ["GET", "/ws/"],
      ["GET", "/%77s"],
      ["GET", "/ws/voice"],
      ["GET", "//ws"],
      ["POST", "/mcp"],
      ["GET", "/mcp/anything"],
      ["GET", "/%6dcp"],
      ["GET", "//mcp"],
      ["POST", "/oauth/mcp/token"],
    ];
    const routeBodies = new Set([
      "projects",
      "mutate",
      "guest",
      "hub",
      "ws",
      "voice",
      "mcp",
      "mcp-sub",
      "oauth-token",
      "private",
    ]);
    const leaked: string[] = [];
    for (const [method, target] of gatedTargets) {
      const response = yield* Effect.promise(() => raw(port, method, target));
      if (routeBodies.has(response.body)) {
        leaked.push(`${method} ${target} -> ${response.status} ${response.body}`);
      }
    }
    expect(leaked).toEqual([]);

    // Browser preflights are answered by the CORS layer, so a signed-out host can still be reached.
    const preflight = yield* Effect.promise(() =>
      raw(port, "OPTIONS", "/api/auth/session", {
        origin: "https://app.example.test",
        "access-control-request-method": "GET",
      }),
    );
    expect(preflight.status).toBe(204);
    expect(preflight.headers["access-control-allow-origin"]).toBeDefined();

    // The sign-in page and bootstrap routes still load while signed out.
    for (const target of ["/", "/assets/app.js", "/api/auth/session"]) {
      const response = yield* Effect.promise(() => raw(port, "GET", target));
      expect(response.status, target).toBe(200);
    }
  }).pipe(
    Effect.scoped,
    Effect.provide(
      Layer.mergeAll(NodeHttpServer.layerTest, NodePlatformCrypto.layer, NodeServices.layer),
    ),
  ),
);
