import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import { it } from "@effect/vitest";
import { DESKTOP_BROWSER_PAIRING_PATH } from "@ocean/contracts/account";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import type * as NetAddress from "effect/net/NetAddress";
import { HttpRouter, HttpServer } from "effect/http";
import { expect, vi } from "vite-plus/test";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as ServerConfig from "../config.ts";

const SECRET = "c".repeat(64);
vi.hoisted(() => {
  process.env.OCEAN_TAURI_UPDATE_SECRET = "c".repeat(64);
});

const AccountHttp = await import("./http.ts");

const fetchLocal = (url: string, headers: Record<string, string>) =>
  // @effect-diagnostics-next-line globalFetch:off -- Exercise the local route in tests.
  fetch(url, { method: "POST", headers });

it.live("the tray's browser link is minted only with the launch secret", () =>
  Effect.gen(function* () {
    const issued = yield* Ref.make(0);
    const auth = {
      createPairingLink: () =>
        Ref.update(issued, (count) => count + 1).pipe(Effect.as({ credential: "pair-token" })),
    } as unknown as EnvironmentAuth.EnvironmentAuth["Service"];

    yield* Layer.build(
      HttpRouter.serve(AccountHttp.layerDesktopBrowserPairing, {
        disableLogger: true,
        disableListenLog: true,
      }).pipe(
        Layer.provide(Layer.succeed(EnvironmentAuth.EnvironmentAuth, auth)),
        Layer.provide(
          Layer.succeed(ServerConfig.ServerConfig, {
            port: 4587,
          } as unknown as ServerConfig.ServerConfig["Service"]),
        ),
      ),
    );
    const server = yield* HttpServer.HttpServer;
    const { port } = server.address as NetAddress.InetAddress;
    const post = (headers: Record<string, string>) =>
      Effect.promise(() =>
        fetchLocal(`http://127.0.0.1:${port}${DESKTOP_BROWSER_PAIRING_PATH}`, headers),
      );

    expect((yield* post({})).status).toBe(404);
    expect((yield* post({ "x-ocean-update-secret": "d".repeat(64) })).status).toBe(404);
    expect(yield* Ref.get(issued)).toBe(0);

    const response = yield* post({ "x-ocean-update-secret": SECRET });
    expect(response.status).toBe(200);
    expect(yield* Ref.get(issued)).toBe(1);
    expect(yield* Effect.promise(() => response.json() as Promise<{ pairingUrl: string }>)).toEqual(
      { pairingUrl: "http://127.0.0.1:4587/pair#token=pair-token" },
    );
  }).pipe(Effect.provide(NodeHttpServer.layerTest)),
);
