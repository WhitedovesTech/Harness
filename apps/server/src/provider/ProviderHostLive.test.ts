import { AuthSessionId, RpcClientId, type HostPowerSnapshot } from "@ocean/contracts";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem";
import * as NodePath from "@effect/platform-node/NodePath";
import * as ProviderHost from "@ocean/provider-core/server/ProviderHost";
import { it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Stream from "effect/Stream";
import { assert, describe } from "vite-plus/test";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as BackgroundPolicy from "../background/BackgroundPolicy.ts";
import * as HostPowerMonitor from "../background/HostPowerMonitor.ts";
import * as ServerConfig from "../config.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import * as ProviderHostLive from "./ProviderHostLive.ts";

const nominalHostPower: HostPowerSnapshot = {
  source: "unknown",
  idle: "unknown",
  idleSeconds: null,
  locked: "unknown",
  suspended: false,
  onBattery: "unknown",
  lowPowerMode: "unknown",
  thermalState: "unknown",
  stale: true,
  updatedAt: DateTime.makeUnsafe("2026-05-13T00:00:00.000Z"),
};

const layerHostPower = Layer.effect(
  HostPowerMonitor.HostPowerMonitor,
  Effect.gen(function* () {
    const changes = yield* PubSub.sliding<HostPowerSnapshot>(1);
    return HostPowerMonitor.HostPowerMonitor.of({
      snapshot: Effect.succeed(nominalHostPower),
      report: (next) => PubSub.publish(changes, next).pipe(Effect.asVoid),
      streamChanges: Stream.fromPubSub(changes),
    });
  }),
);

const layerSettings = ServerSettingsService.layerTest();
const layerBackground = BackgroundPolicy.layer.pipe(
  Layer.provide(layerHostPower),
  Layer.provideMerge(layerSettings),
);

const layerDeps = ServerConfig.layerTest(process.cwd(), {
  prefix: "provider-host-demand-test",
}).pipe(
  Layer.provideMerge(Layer.mergeAll(NodeFileSystem.layer, NodePath.layer, NodeCrypto.layer)),
  Layer.provideMerge(Layer.mock(ServerSecretStore.ServerSecretStore)({})),
  Layer.provideMerge(layerSettings),
  Layer.provideMerge(layerBackground),
);

describe("ProviderHostLive awaitBackgroundDemand", () => {
  it.effect("completes only once a client lease demands the scope", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const host = yield* ProviderHost.ProviderHost;
        const policy = yield* BackgroundPolicy.BackgroundPolicy;
        const awaitDemand = host.awaitBackgroundDemand;
        assert.isDefined(awaitDemand);

        const fiber = yield* Effect.forkScoped(awaitDemand({ type: "provider-status" }));
        yield* Effect.yieldNow;
        assert.isUndefined(fiber.pollUnsafe());

        yield* policy.reportClientActivity(AuthSessionId.make("session-1"), RpcClientId.make(1), {
          clientId: "client-1",
          clientKind: "web",
          visible: true,
          focused: true,
          recentlyInteracted: true,
          scopes: [{ type: "provider-status" }],
          ttlMs: 45_000,
          observedAt: DateTime.makeUnsafe("2026-05-13T00:00:00.000Z"),
        });

        yield* Fiber.join(fiber).pipe(Effect.timeout("5 seconds"));
      }),
    ).pipe(Effect.provide(Layer.provideMerge(ProviderHostLive.layer, layerDeps))),
  );
});
