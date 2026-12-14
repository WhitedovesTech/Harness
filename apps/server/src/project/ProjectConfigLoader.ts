import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import { PROJECT_CONFIG_FILE_NAME, type ProjectConfig } from "@ocean/contracts";
import { ProjectConfigFromJson } from "@ocean/shared/projectConfig";

const decodeProjectConfigJson = Schema.decodeEffect(ProjectConfigFromJson);

export class ProjectConfigLoadError extends Schema.TaggedError<ProjectConfigLoadError>()(
  "ProjectConfigLoadError",
  {
    operation: Schema.Literals(["read", "decode"]),
    workspaceRoot: Schema.String,
    filePath: Schema.String,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Failed to ${this.operation} ${PROJECT_CONFIG_FILE_NAME} at ${this.filePath}.`;
  }
}

export class ProjectConfigLoader extends Context.Service<
  ProjectConfigLoader,
  {
    /** Never fails; missing/unreadable/invalid files return none, with warnings for invalid files. */
    readonly load: (workspaceRoot: string) => Effect.Effect<Option.Option<ProjectConfig>>;
  }
>()("ocean/project/ProjectConfigLoader") {}

const logProjectConfigLoadError = (error: ProjectConfigLoadError) =>
  Effect.logWarning(error).pipe(
    Effect.annotateLogs({
      operation: error.operation,
      workspaceRoot: error.workspaceRoot,
      filePath: error.filePath,
      errorTag: error._tag,
    }),
  );

/** @public */
export const make = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;

  const load: ProjectConfigLoader["Service"]["load"] = Effect.fn("ProjectConfigLoader.load")(
    function* (workspaceRoot) {
      const filePath = path.join(workspaceRoot, PROJECT_CONFIG_FILE_NAME);
      const raw = yield* fileSystem.readFileString(filePath).pipe(
        Effect.asSome,
        Effect.catchTags({
          PlatformError: (error) =>
            error.reason._tag === "NotFound"
              ? Effect.succeed(Option.none<string>())
              : logProjectConfigLoadError(
                  new ProjectConfigLoadError({
                    operation: "read",
                    workspaceRoot,
                    filePath,
                    cause: error,
                  }),
                ).pipe(Effect.as(Option.none<string>())),
        }),
      );
      if (Option.isNone(raw)) {
        return Option.none<ProjectConfig>();
      }
      return yield* decodeProjectConfigJson(raw.value).pipe(
        Effect.asSome,
        Effect.catchTags({
          SchemaError: (error) =>
            logProjectConfigLoadError(
              new ProjectConfigLoadError({
                operation: "decode",
                workspaceRoot,
                filePath,
                cause: error,
              }),
            ).pipe(Effect.as(Option.none<ProjectConfig>())),
        }),
      );
    },
  );

  return ProjectConfigLoader.of({ load });
});

export const layer = Layer.effect(ProjectConfigLoader, make);
