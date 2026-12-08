import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { DeepSeekSettings } from "@ocean/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as PlatformError from "effect/PlatformError";
import * as Schema from "effect/Schema";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import { ChildProcessSpawner } from "effect/process";
import * as EffectAcpErrors from "effect-acp/errors";

import {
  buildDeepSeekAcpSpawnInput,
  checkDeepSeekProviderStatus,
  DEEPSEEK_ACP_ARGS,
  extractDeepSeekModels,
  isolateDeepSeekProbeHistory,
} from "./DeepSeekDriver.ts";

const encoder = new TextEncoder();
const enabledSettings = Schema.decodeSync(DeepSeekSettings)({ enabled: true });

function makeProcessHandle(output: { readonly stdout: string; readonly code: number }) {
  return ChildProcessSpawner.makeHandle({
    pid: ChildProcessSpawner.ProcessId(900_000_010),
    exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(output.code)),
    isRunning: Effect.succeed(false),
    kill: () => Effect.void,
    unref: Effect.succeed(Effect.void),
    stdin: Sink.drain,
    stdout:
      output.stdout.length === 0 ? Stream.empty : Stream.succeed(encoder.encode(output.stdout)),
    stderr: Stream.empty,
    all: Stream.empty,
    getInputFd: () => Sink.drain,
    getOutputFd: () => Stream.empty,
  });
}

function spawnerLayer(
  spawn: (
    command: unknown,
  ) => Effect.Effect<ChildProcessSpawner.ChildProcessHandle, PlatformError.PlatformError>,
) {
  return Layer.succeed(
    ChildProcessSpawner.ChildProcessSpawner,
    ChildProcessSpawner.make((command) => spawn(command)),
  );
}

describe("DeepSeekDriver", () => {
  it("builds dsh --profile acp spawn inputs", () => {
    const defaultSpawn = buildDeepSeekAcpSpawnInput(enabledSettings, "/repo");
    assert.strictEqual(defaultSpawn.command, "dsh");
    assert.deepStrictEqual(defaultSpawn.args, [...DEEPSEEK_ACP_ARGS]);
    assert.deepStrictEqual(defaultSpawn.args, ["--profile", "acp"]);

    const customSpawn = buildDeepSeekAcpSpawnInput({ binaryPath: "/opt/bin/dsh" }, "/repo", {
      DEEPSEEK_API_KEY: "sk-test",
    });
    assert.strictEqual(customSpawn.command, "/opt/bin/dsh");
    assert.deepStrictEqual(customSpawn.args, ["--profile", "acp"]);
    assert.strictEqual(customSpawn.env?.DEEPSEEK_API_KEY, "sk-test");
  });

  it.effect("isolates DeepSeek probe history with a temporary --patch config", () =>
    Effect.gen(function* () {
      const baseSpawn = buildDeepSeekAcpSpawnInput(enabledSettings, "/repo");
      const isolated = yield* isolateDeepSeekProbeHistory(baseSpawn);
      const patchFlagIndex = isolated.args.indexOf("--patch");
      assert.isAtLeast(patchFlagIndex, 0);
      const patchPath = isolated.args[patchFlagIndex + 1];
      assert.isDefined(patchPath);

      const fs = yield* FileSystem.FileSystem;
      const rawPatch = yield* fs.readFileString(patchPath!);
      const parsed = JSON.parse(rawPatch) as Array<{ id: string; disabled?: boolean }>;
      assert.isTrue(parsed.some((entry) => entry.id === "session-persistence-jsonl"));
      assert.isTrue(
        parsed.some((entry) => entry.id === "session-projection-cache" && entry.disabled === true),
      );
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it("extracts models from ACP model state and preserves the default slug", () => {
    const models = extractDeepSeekModels(undefined, {
      currentModelId: "deepseek-reasoner",
      availableModels: [
        { modelId: "deepseek-chat", name: "DeepSeek Chat" },
        { modelId: "deepseek-reasoner", name: "DeepSeek Reasoner" },
      ],
    });
    assert.isDefined(models);
    assert.strictEqual(models?.[0]?.slug, "deepseek-chat");
    assert.strictEqual(models?.[1]?.slug, "default");
    assert.strictEqual(models?.[1]?.name, "DeepSeek Reasoner");
    assert.deepStrictEqual(models?.[1]?.aliases, ["deepseek-reasoner"]);
  });

  it.effect("reports install hint when dsh is missing from PATH", () =>
    checkDeepSeekProviderStatus(enabledSettings, {}).pipe(
      Effect.map((snapshot) => {
        assert.strictEqual(snapshot.installed, false);
        assert.strictEqual(snapshot.status, "error");
        assert.include(snapshot.message ?? "", "@deepseek-ai/dsh");
      }),
      Effect.provide(
        Layer.mergeAll(
          NodeServices.layer,
          NodeCrypto.layer,
          spawnerLayer(() =>
            Effect.fail(
              PlatformError.systemError({
                _tag: "NotFound",
                module: "ChildProcess",
                method: "spawn",
                description: "spawn dsh ENOENT",
              }),
            ),
          ),
        ),
      ),
    ),
  );

  it.effect(
    "reports unauthenticated with sign-in hint when ACP probe requires authentication",
    () =>
      checkDeepSeekProviderStatus(
        enabledSettings,
        {},
        {
          probeAcp: () =>
            Effect.fail(
              new EffectAcpErrors.AcpRequestError({
                code: -32000,
                errorMessage: "Authentication required",
                method: "session/new",
              }),
            ),
        },
      ).pipe(
        Effect.map((snapshot) => {
          assert.strictEqual(snapshot.installed, true);
          assert.strictEqual(snapshot.version, "0.4.2");
          assert.strictEqual(snapshot.status, "error");
          assert.strictEqual(snapshot.auth.status, "unauthenticated");
          assert.include(snapshot.message ?? "", "dsh web");
          assert.include(snapshot.message ?? "", "DEEPSEEK_API_KEY");
        }),
        Effect.provide(
          Layer.mergeAll(
            NodeServices.layer,
            NodeCrypto.layer,
            spawnerLayer(() =>
              Effect.succeed(makeProcessHandle({ stdout: "dsh 0.4.2\n", code: 0 })),
            ),
          ),
        ),
      ),
  );

  it.effect("reports ready with API key auth when DEEPSEEK_API_KEY is configured", () =>
    checkDeepSeekProviderStatus(
      enabledSettings,
      { DEEPSEEK_API_KEY: "sk-deepseek-test" },
      {
        probeAcp: () =>
          Effect.succeed([
            {
              slug: "default",
              name: "DeepSeek Chat",
              isCustom: false,
              isDefault: true,
              capabilities: { optionDescriptors: [] },
            },
          ]),
      },
    ).pipe(
      Effect.map((snapshot) => {
        assert.strictEqual(snapshot.installed, true);
        assert.strictEqual(snapshot.status, "ready");
        assert.strictEqual(snapshot.auth.status, "authenticated");
        assert.strictEqual(snapshot.auth.type, "api_key");
        assert.strictEqual(snapshot.models[0]?.name, "DeepSeek Chat");
      }),
      Effect.provide(
        Layer.mergeAll(
          NodeServices.layer,
          NodeCrypto.layer,
          spawnerLayer(() => Effect.succeed(makeProcessHandle({ stdout: "dsh 0.4.2\n", code: 0 }))),
        ),
      ),
    ),
  );
});
