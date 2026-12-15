import { EnvironmentId, ProjectId } from "@ocean/contracts";
import { expect, it } from "@effect/vitest";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeSqliteClient from "@ocean/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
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
import * as ProjectNotebookService from "../../../project/ProjectNotebookService.ts";
import * as ThreadLaunch from "../../../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagement from "../../../orchestration-v2/ThreadManagementService.ts";
import * as PeerForwarding from "../../../peer/PeerForwarding.ts";
import * as Repositories from "../../../sourceControl/SourceControlRepositoryService.ts";
import { runMigrations } from "../../../persistence/Migrations.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import * as ProjectHandlers from "./handlers.ts";
import { ProjectToolkit } from "./tools.ts";

const projectId = ProjectId.make("project-notebook-mcp");
const database = NodeSqliteClient.layer({ filename: ":memory:" });

const dependencies = Layer.mergeAll(
  database,
  ProjectNotebookService.layer.pipe(Layer.provide(database)),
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
  Layer.provideMerge(
    ServerConfig.layerTest(process.cwd(), { prefix: "ocean-notebook-mcp-" }).pipe(
      Layer.provide(NodeServices.layer),
    ),
  ),
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);

it.effect("notebook MCP tools read, append, and replace", () =>
  Effect.gen(function* () {
    yield* runMigrations();
    const toolkit = yield* ProjectToolkit.pipe(
      Effect.provide(McpToolAccess.HandlersLayer.layer(ProjectHandlers.layer)),
    );
    const emptyResults = yield* toolkit
      .handle("ocean_notebook_read", { projectId })
      .pipe(Stream.unwrap, Stream.runCollect);
    expect(emptyResults.at(-1)?.result).toMatchObject({
      projectId,
      content: "",
      revision: 0,
      updatedAt: null,
    });

    const appendedResults = yield* toolkit
      .handle("ocean_notebook_append", { projectId, content: "alpha" })
      .pipe(Stream.unwrap, Stream.runCollect);
    expect(appendedResults.at(-1)?.result).toMatchObject({
      projectId,
      content: "alpha",
      revision: 1,
    });

    const appendedAgainResults = yield* toolkit
      .handle("ocean_notebook_append", { projectId, content: "beta" })
      .pipe(Stream.unwrap, Stream.runCollect);
    expect(appendedAgainResults.at(-1)?.result).toMatchObject({
      content: "alpha\nbeta",
      revision: 2,
    });

    const replacedResults = yield* toolkit
      .handle("ocean_notebook_replace", {
        projectId,
        find: "beta",
        replacement: "gamma",
      })
      .pipe(Stream.unwrap, Stream.runCollect);
    expect(replacedResults.at(-1)?.result).toMatchObject({
      content: "alpha\ngamma",
      revision: 3,
    });

    const missingResults = yield* toolkit
      .handle("ocean_notebook_replace", {
        projectId,
        find: "absent",
        replacement: "x",
      })
      .pipe(Stream.unwrap, Stream.runCollect);
    expect(missingResults.at(-1)?.result).toMatchObject({ code: "invalid_request" });

    const readResults = yield* toolkit
      .handle("ocean_notebook_read", { projectId })
      .pipe(Stream.unwrap, Stream.runCollect);
    expect(readResults.at(-1)?.result).toMatchObject({ content: "alpha\ngamma", revision: 3 });
  }).pipe(Effect.provide(dependencies)),
);
