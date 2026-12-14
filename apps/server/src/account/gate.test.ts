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

// No Control session exists in this fixture and nothing listens at the default
// Control address, so the account service starts signed out with Control
// unreachable. Workspace routes must still be served: environment pairing, not
// Control sign-in, is their authorization boundary.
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

it.live("signed-out hosts serve every workspace route, however the path is written", () =>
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
    ).pipe(Layer.provide(ServerHttp.layerBrowserApiCors));
    yield* Layer.build(
      HttpRouter.serve(Layer.mergeAll(routes, AccountHttp.layerSignInState), {
        disableLogger: true,
        disableListenLog: true,
      }).pipe(Layer.provideMerge(accountLayer)),
    );
    const server = yield* HttpServer.HttpServer;
    const { port } = server.address as NetAddress.InetAddress;

    // Exact bodies for the routes the router itself matches on these targets;
    // the non-canonical spellings only need to be served (200, never the old
    // 403 account gate), since how the router folds them is its own business.
    const workspaceTargets: Array<[string, string, string | null]> = [
      ["GET", "/api/projects", "projects"],
      ["GET", "/api/projects?x=1", "projects"],
      ["GET", "/API/projects", "projects"],
      ["GET", "/%61pi/projects", null],
      ["GET", "/api%2Fprojects", null],
      ["GET", "//api/projects", null],
      ["GET", "/./api/projects", null],
      ["GET", "/api/./projects", null],
      ["GET", "/api//projects", null],
      ["GET", "/static/../api/projects", null],
      ["GET", "/api/projects/", null],
      ["GET", "/api/guest/abc", "guest"],
      ["POST", "/api/projects/mutate", "mutate"],
      ["DELETE", "/api/device-hub/anything", "hub"],
      ["PATCH", "/api/device-hub/anything", "hub"],
      ["GET", "/ws", "ws"],
      ["GET", "/ws/", null],
      ["GET", "/%77s", null],
      ["GET", "/ws/voice", "voice"],
      ["GET", "//ws", null],
      ["POST", "/mcp", "mcp"],
      ["GET", "/mcp/anything", "mcp-sub"],
      ["GET", "/%6dcp", null],
      ["GET", "//mcp", null],
      ["POST", "/oauth/mcp/token", "oauth-token"],
    ];
    for (const [method, target, body] of workspaceTargets) {
      const response = yield* Effect.promise(() => raw(port, method, target));
      expect(response.status, `${method} ${target}`).toBe(200);
      if (body !== null) expect(response.body, `${method} ${target}`).toBe(body);
    }

    // A host with no Control session never requires sign-in.
    const signInState = yield* Effect.promise(() =>
      raw(port, "GET", "/.well-known/ocean/account-sign-in"),
    );
    expect(signInState.status).toBe(200);
    expect(JSON.parse(signInState.body)).toEqual({ required: false });

    // Browser preflights are answered by the CORS layer.
    const preflight = yield* Effect.promise(() =>
      raw(port, "OPTIONS", "/api/auth/session", {
        origin: "https://app.example.test",
        "access-control-request-method": "GET",
      }),
    );
    expect(preflight.status).toBe(204);
    expect(preflight.headers["access-control-allow-origin"]).toBeDefined();

    // Bootstrap and static routes load as before.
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
