import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  BeastModeError,
  EnvironmentId,
  ProviderInstanceId,
  ThreadId,
  type BeastModeIntent,
} from "@ocean/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import { McpSchema, McpServer } from "effect/ai";

import * as BeastModeService from "../../../beastMode/BeastModeService.ts";
import * as ServerConfig from "../../../config.ts";
import * as McpHttpServer from "../../McpHttpServer.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccessTestkit from "../../McpToolAccess.testkit.ts";

const threadId = ThreadId.make("thread-pc-tools");

const scope = (
  overrides: Partial<McpInvocationContext.McpInvocationScope> = {},
): McpInvocationContext.McpInvocationScope => ({
  environmentId: EnvironmentId.make("environment-pc-tools"),
  requestNamespace: "provider-session-pc-tools",
  thread: {
    threadId,
    providerSessionId: "provider-session-pc-tools",
    providerInstanceId: ProviderInstanceId.make("codex"),
  },
  client: undefined,
  capabilities: new Set(),
  issuedAt: 1,
  ...overrides,
});

const client = McpSchema.McpServerClient.of({
  clientId: 1,
  clientCapabilities: {},
  clientInfo: { name: "mcp-test", version: "1.0.0" },
  protocolVersion: "2025-06-18",
  initializePayload: {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "mcp-test", version: "1.0.0" },
  },
  getClient: Effect.die("unused"),
});

const calls: Array<string> = [];

// No real desktop is reachable from here: the service itself is replaced.
const layerBeastModeMock = Layer.mock(BeastModeService.BeastModeService)({
  screenshot: () =>
    Effect.succeed({
      pngBase64: "AAAA",
      imageWidth: 640,
      imageHeight: 360,
      screenX: 0,
      screenY: 0,
      screenWidth: 1280,
      screenHeight: 720,
    }),
  listWindows: () => Effect.succeed([{ id: "1", app: "notepad", title: "Untitled" }]),
  click: (_caller, input) =>
    Effect.sync(
      () => void calls.push(`click ${input.x},${input.y} ${input.button} ${input.intent}`),
    ),
  typeText: (_caller, input) =>
    input.intent === "send"
      ? Effect.fail(new BeastModeError({ reason: "approval_denied" }))
      : Effect.sync(() => void calls.push(`type ${input.text.length}`)),
});

const layerTest = McpHttpServer.layerBeastModeToolkit.pipe(
  Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
  Layer.provideMerge(McpToolAccessTestkit.liveThreadsLayer),
  Layer.provide(layerBeastModeMock),
  Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "ocean-pc-tools-test-" })),
  Layer.provide(NodeServices.layer),
);

const listedFor = (
  server: McpServer.McpServer["Service"],
  request: McpInvocationContext.McpInvocationScope,
) =>
  Effect.sync(() => {
    const names: Array<string> = [];
    for (const { tool, annotations } of server.tools) {
      const enabledWhen = Context.getOrUndefined(annotations, McpSchema.EnabledWhen);
      if (enabledWhen === undefined || enabledWhen({ protocolVersion: "", capabilities: {} })) {
        names.push(tool.name);
      }
    }
    return names.toSorted();
  }).pipe(Effect.provideService(McpInvocationContext.McpInvocationContext, request));

const ALL_TOOLS = [
  "ocean_pc_click",
  "ocean_pc_focus",
  "ocean_pc_keys",
  "ocean_pc_launch",
  "ocean_pc_screenshot",
  "ocean_pc_scroll",
  "ocean_pc_type",
  "ocean_pc_windows",
];

it.effect("lists the computer-control tools only while Beast Mode is on, and only to threads", () =>
  Effect.gen(function* () {
    const server = yield* McpServer.McpServer;
    assert.deepEqual(server.tools.map(({ tool }) => tool.name).toSorted(), ALL_TOOLS);

    assert.deepEqual(yield* listedFor(server, scope()), []);
    assert.deepEqual(yield* listedFor(server, scope({ beastMode: false })), []);
    assert.deepEqual(yield* listedFor(server, scope({ beastMode: true })), ALL_TOOLS);
    assert.deepEqual(yield* listedFor(server, scope({ beastMode: true, thread: undefined })), []);
  }).pipe(Effect.scoped, Effect.provide(layerTest)),
);

it.effect(
  "runs a tool, returns the screenshot as image content and returns a refusal as an error",
  () =>
    Effect.gen(function* () {
      const server = yield* McpServer.McpServer;
      const call = (name: string, args: Record<string, unknown>) =>
        server
          .callTool({ name, arguments: args })
          .pipe(
            Effect.provideService(
              McpInvocationContext.McpInvocationContext,
              scope({ beastMode: true }),
            ),
            Effect.provideService(McpSchema.McpServerClient, client),
          );

      const shot = yield* call("ocean_pc_screenshot", {});
      assert.isFalse(shot.isError);
      assert.deepEqual(
        shot.content.map((entry) => entry.type),
        ["text", "image"],
      );
      assert.deepEqual(shot.structuredContent, {
        screenshot: { mimeType: "image/png", width: 640, height: 360 },
      });

      const intent: BeastModeIntent = "delete";
      const clicked = yield* call("ocean_pc_click", { x: 5, y: 6, intent });
      assert.isFalse(clicked.isError);
      assert.deepEqual(calls, ["click 5,6 left delete"]);

      const windows = yield* call("ocean_pc_windows", {});
      assert.deepEqual(windows.structuredContent, {
        windows: [{ id: "1", app: "notepad", title: "Untitled" }],
      });

      // An input with no declared intent is refused before any handler runs.
      const missingIntent = yield* Effect.exit(call("ocean_pc_click", { x: 5, y: 6 }));
      assert.isTrue(Exit.isFailure(missingIntent));
      assert.lengthOf(calls, 1);

      const declined = yield* call("ocean_pc_type", { text: "hello", intent: "send" });
      assert.isTrue(declined.isError);
      assert.include(JSON.stringify(declined.content), "approval_denied");
      assert.lengthOf(calls, 1);
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
);
