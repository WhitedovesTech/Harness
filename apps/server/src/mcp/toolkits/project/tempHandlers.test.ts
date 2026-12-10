import { EnvironmentId, TempItemId } from "@ocean/contracts";
import { expect, it } from "@effect/vitest";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeSqliteClient from "@ocean/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";

import * as DocumentText from "../../../provider/DocumentText.ts";
import * as ProviderRegistry from "../../../provider/ProviderRegistry.ts";
import * as ServerConfig from "../../../config.ts";
import * as ServerSettings from "../../../serverSettings.ts";
import * as GitVcsDriver from "../../../vcs/GitVcsDriver.ts";
import * as VcsProcess from "../../../vcs/VcsProcess.ts";
import * as ManagedProjectFolders from "../../../project/ManagedProjectFolders.ts";
import * as Project from "../../../project/ProjectService.ts";
import * as ProjectCloneTracker from "../../../project/ProjectCloneTracker.ts";
import * as TempStoreService from "../../../temp/TempStoreService.ts";
import * as ThreadLaunch from "../../../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagement from "../../../orchestration-v2/ThreadManagementService.ts";
import * as PeerForwarding from "../../../peer/PeerForwarding.ts";
import * as Repositories from "../../../sourceControl/SourceControlRepositoryService.ts";
import { runMigrations } from "../../../persistence/Migrations.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import * as ProjectHandlers from "./handlers.ts";
import { ProjectToolkit } from "./tools.ts";

const database = NodeSqliteClient.layer({ filename: ":memory:" });
const serverConfig = ServerConfig.layerTest(process.cwd(), {
  prefix: "ocean-temp-mcp-",
}).pipe(Layer.provide(NodeServices.layer));
const infra = Layer.mergeAll(database, NodeServices.layer, NodeCrypto.layer, serverConfig);

const dependencies = Layer.mergeAll(
  infra,
  TempStoreService.layer.pipe(Layer.provide(infra)),
  Layer.mock(ProviderRegistry.ProviderRegistry)({
    getProviders: Effect.succeed([]),
    refreshWorkspaceSnapshot: () => Effect.succeed([]),
  }),
  ServerSettings.layerTest({}),
  Layer.succeed(McpInvocationContext.McpInvocationContext, {
    environmentId: EnvironmentId.make("environment"),
    requestNamespace: "client:session-1",
    thread: undefined,
    client: {
      sessionId: "session-1",
      label: "Claude Code",
      access: "full-access",
    },
    issuedAt: 0,
    capabilities: new Set(["orchestration" as const]),
  }),
  Layer.mock(ThreadManagement.ThreadManagementService)({}),
  Layer.mock(ThreadLaunch.ThreadLaunchService)({}),
  Layer.mock(Project.ProjectService)({}),
  Layer.mock(PeerForwarding.PeerForwarding)({}),
  Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({
    namedProjectsRoot: "/projects",
    isScratchProject: () => Effect.succeed(false),
  }),
  Layer.mock(ProjectCloneTracker.ProjectCloneTracker)({}),
  Layer.mock(Repositories.SourceControlRepositoryService)({}),
).pipe(
  Layer.provideMerge(DocumentText.layer.pipe(Layer.provideMerge(NodeServices.layer))),
  Layer.provideMerge(GitVcsDriver.layer),
  Layer.provideMerge(VcsProcess.layer),
  Layer.provideMerge(serverConfig),
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);

it.effect("temp MCP tools create, list, keep, and remove", () =>
  Effect.gen(function* () {
    yield* runMigrations();
    const toolkit = yield* ProjectToolkit.pipe(
      Effect.provide(McpToolAccess.HandlersLayer.layer(ProjectHandlers.layer)),
    );
    const config = yield* ServerConfig.ServerConfig;
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;

    const createdResults = yield* toolkit
      .handle("ocean_temp_create", {
        name: "skill-repo",
        source: "https://example.invalid/skill.git",
      })
      .pipe(Stream.unwrap, Stream.runCollect);
    const created = createdResults.at(-1)?.result as { id: string; path: string; status: string };
    expect(created.status).toBe("unreviewed");
    expect(created.path.startsWith(config.tempDir + path.sep)).toBe(true);
    expect(yield* fs.exists(created.path)).toBe(true);

    yield* fs.writeFileString(path.join(created.path, "skill.md"), "hello");

    const listedResults = yield* toolkit
      .handle("ocean_temp_list", {})
      .pipe(Stream.unwrap, Stream.runCollect);
    const listed = listedResults.at(-1)?.result as unknown as {
      items: ReadonlyArray<{ id: string; sizeBytes: number; status: string }>;
    };
    expect(listed.items).toHaveLength(1);
    expect(listed.items[0]?.sizeBytes).toBe(5);
    expect(listed.items[0]?.status).toBe("unreviewed");

    const keptResults = yield* toolkit
      .handle("ocean_temp_keep", { id: TempItemId.make(created.id) })
      .pipe(Stream.unwrap, Stream.runCollect);
    expect(keptResults.at(-1)?.result).toMatchObject({ id: created.id, status: "kept" });

    const removedResults = yield* toolkit
      .handle("ocean_temp_remove", { id: TempItemId.make(created.id) })
      .pipe(Stream.unwrap, Stream.runCollect);
    expect(removedResults.at(-1)?.result).toMatchObject({ id: created.id });
    expect(yield* fs.exists(created.path)).toBe(false);

    const relistedResults = yield* toolkit
      .handle("ocean_temp_list", {})
      .pipe(Stream.unwrap, Stream.runCollect);
    const relisted = relistedResults.at(-1)?.result as unknown as { items: unknown[] } | undefined;
    expect(relisted?.items).toHaveLength(0);
  }).pipe(Effect.provide(dependencies)),
);
