import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import { it } from "@effect/vitest";
import { DESKTOP_BEAST_MODE_STOP_PATH } from "@ocean/contracts/account";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import type * as NetAddress from "effect/net/NetAddress";
import { HttpRouter, HttpServer } from "effect/http";
import { expect, vi } from "vite-plus/test";

import { BeastModeService } from "../beastMode/BeastModeService.ts";

const SECRET = "c".repeat(64);
vi.hoisted(() => {
  process.env.OCEAN_TAURI_UPDATE_SECRET = "c".repeat(64);
});

const AccountHttp = await import("./http.ts");

const fetchLocal = (url: string, headers: Record<string, string>) =>
  // @effect-diagnostics-next-line globalFetch:off -- Exercise the local route in tests.
  fetch(url, { method: "POST", headers });

it.live("the shell's kill switch stops Beast Mode only with the launch secret", () =>
  Effect.gen(function* () {
    const stops = yield* Ref.make(0);
    const beastMode = {
      stop: Ref.update(stops, (count) => count + 1),
    } as unknown as BeastModeService["Service"];

    yield* Layer.build(
      HttpRouter.serve(AccountHttp.layerDesktopBeastModeStop, {
        disableLogger: true,
        disableListenLog: true,
      }).pipe(Layer.provide(Layer.succeed(BeastModeService, beastMode))),
    );
    const server = yield* HttpServer.HttpServer;
    const { port } = server.address as NetAddress.InetAddress;
    const post = (headers: Record<string, string>) =>
      Effect.promise(() =>
        fetchLocal(`http://127.0.0.1:${port}${DESKTOP_BEAST_MODE_STOP_PATH}`, headers),
      );

    expect((yield* post({})).status).toBe(404);
    expect((yield* post({ "x-ocean-update-secret": "d".repeat(64) })).status).toBe(404);
    expect(yield* Ref.get(stops)).toBe(0);

    expect((yield* post({ "x-ocean-update-secret": SECRET })).status).toBe(204);
    expect(yield* Ref.get(stops)).toBe(1);
  }).pipe(Effect.provide(NodeHttpServer.layerTest)),
);
