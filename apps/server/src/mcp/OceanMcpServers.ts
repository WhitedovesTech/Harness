// @effect-diagnostics nodeBuiltinImport:off - Reads and writes Ocean's mcp.json on disk, as OceanCliSync does.
import {
  type OceanMcpServer,
  type OceanMcpServerListResult,
  type OceanMcpServerRemoveInput,
  type OceanMcpServerUpsertInput,
  OceanMcpServerError,
} from "@ocean/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Semaphore from "effect/Semaphore";
import * as ServerConfig from "../config.ts";
import * as OceanCliSync from "./OceanCliSync.ts";

const BUILT_IN_NAME = "obscura";
const SERVER_NAME = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const ENV_KEY = /^[A-Za-z_][A-Za-z0-9_]*$/;
const MAX_ARGS = 64;
const MAX_ARG_LENGTH = 4096;
const MAX_ENV_KEYS = 64;

type Entry = OceanCliSync.OceanMcpServerConfig;

interface FileState {
  readonly previous: string | undefined;
  readonly root: Record<string, unknown>;
  /** Every entry as written in the file, so saving never drops one Ocean cannot read. */
  readonly servers: Record<string, unknown>;
  readonly readable: Record<string, Entry>;
  readonly skipped: ReadonlyArray<string>;
}

const fail = (reason: string, cause?: unknown) =>
  Effect.fail(
    cause === undefined
      ? new OceanMcpServerError({ reason })
      : new OceanMcpServerError({ reason, cause }),
  );

function validationMessage(input: OceanMcpServerUpsertInput): string | undefined {
  if (!SERVER_NAME.test(input.name)) {
    return "The server name must be 1-64 letters, digits, underscores or dashes.";
  }
  // The built-in entry only changes `enabled`; the upsert rejects any other field itself.
  if (input.name === BUILT_IN_NAME) return undefined;
  if ((input.url === undefined) === (input.command === undefined)) {
    return "Provide either a URL or a command, not both.";
  }
  if (input.url !== undefined) {
    let protocol: string | undefined;
    try {
      protocol = new URL(input.url.trim()).protocol;
    } catch {
      protocol = undefined;
    }
    if (protocol !== "http:" && protocol !== "https:") {
      return "The server URL must start with http:// or https://.";
    }
  }
  if (input.command !== undefined && input.command.trim() === "") {
    return "The command cannot be empty.";
  }
  const args = input.args ?? [];
  if (args.length > MAX_ARGS) return `A server can have at most ${MAX_ARGS} arguments.`;
  if (args.some((arg) => arg.length > MAX_ARG_LENGTH)) {
    return `An argument cannot be longer than ${MAX_ARG_LENGTH} characters.`;
  }
  const env = input.env;
  if (env !== undefined) {
    const keys = Object.keys(env);
    if (keys.length > MAX_ENV_KEYS) {
      return `A server can have at most ${MAX_ENV_KEYS} environment variables.`;
    }
    if (keys.some((key) => !ENV_KEY.test(key))) {
      return "An environment variable name may only use letters, digits and underscores.";
    }
  }
  return undefined;
}

function serverStatus(cfg: Entry): Effect.Effect<OceanMcpServer["status"]> {
  if (cfg.url === undefined) return Effect.succeed("local");
  const target = OceanCliSync.loopbackTarget(cfg.url);
  if (target === undefined) return Effect.succeed("remote");
  return Effect.tryPromise({
    try: () => OceanCliSync.checkTcpPort(target.host, target.port),
    catch: (cause) => new OceanMcpServerError({ reason: "Could not probe the MCP server.", cause }),
  }).pipe(
    Effect.orElseSucceed(() => false),
    Effect.map((online) => (online ? "online" : "offline")),
  );
}

function toServer(name: string, cfg: Entry): Effect.Effect<OceanMcpServer> {
  return serverStatus(cfg).pipe(
    Effect.map((status) => ({
      name,
      transport: cfg.url === undefined ? "stdio" : "http",
      ...(cfg.url === undefined ? {} : { url: cfg.url }),
      ...(cfg.command === undefined ? {} : { command: cfg.command }),
      args: cfg.args === undefined ? [] : [...cfg.args],
      envKeys: Object.keys(cfg.env ?? {}),
      enabled: cfg.enabled !== false,
      builtIn: name === BUILT_IN_NAME,
      status,
    })),
  );
}

export class OceanMcpServers extends Context.Service<
  OceanMcpServers,
  {
    readonly list: Effect.Effect<OceanMcpServerListResult, OceanMcpServerError>;
    readonly upsert: (
      input: OceanMcpServerUpsertInput,
    ) => Effect.Effect<OceanMcpServerListResult, OceanMcpServerError>;
    readonly remove: (
      input: OceanMcpServerRemoveInput,
    ) => Effect.Effect<OceanMcpServerListResult, OceanMcpServerError>;
  }
>()("ocean/mcp/OceanMcpServers") {}

const make = Effect.gen(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const path = yield* Path.Path;
  const cliSync = yield* OceanCliSync.OceanCliSync;
  const semaphore = yield* Semaphore.make(1);
  const mcpJsonPath = path.join(config.baseDir, "mcp.json");

  const readState = Effect.fn("OceanMcpServers.read")(function* () {
    const previous = yield* Effect.tryPromise({
      try: () => OceanCliSync.readOptionalText(mcpJsonPath),
      catch: (cause) =>
        new OceanMcpServerError({ reason: "Could not read Ocean's MCP servers.", cause }),
    });
    const root = OceanCliSync.parseJsonObject(previous);
    if (root === undefined) {
      return yield* fail("Ocean's MCP config is not a valid JSON object.");
    }
    const raw = root.mcpServers;
    const { servers: readable, skipped } = OceanCliSync.readableOceanMcpServers(raw);
    return {
      previous,
      root,
      servers:
        raw !== null && typeof raw === "object" && !Array.isArray(raw)
          ? { ...(raw as Record<string, unknown>) }
          : {},
      readable,
      skipped,
    } satisfies FileState;
  });

  const save = Effect.fn("OceanMcpServers.save")(function* (
    state: FileState,
    retired: ReadonlyArray<string> = [],
  ) {
    const warnings: string[] = [];
    const written = yield* Effect.tryPromise({
      try: () =>
        OceanCliSync.writeJsonIfChanged(
          mcpJsonPath,
          { ...state.root, mcpServers: state.servers },
          state.previous,
          (message) => warnings.push(message),
        ),
      catch: (cause) =>
        new OceanMcpServerError({ reason: "Could not save Ocean's MCP servers.", cause }),
    });
    for (const message of warnings) yield* Effect.logWarning(message);
    if (written === false && warnings.length > 0) {
      return yield* fail("Ocean's MCP config changed while saving. Try again.");
    }
    yield* cliSync.retireServers(retired);
  });

  const list = Effect.fn("OceanMcpServers.list")(function* () {
    const { readable, skipped } = yield* readState();
    for (const name of skipped) {
      yield* Effect.logWarning(`Skipped malformed MCP server "${name}" in Ocean's mcp.json.`);
    }
    const entries = Object.entries(readable).sort(([left], [right]) => left.localeCompare(right));
    const mapped = yield* Effect.forEach(entries, ([name, cfg]) => toServer(name, cfg));
    return { servers: mapped } satisfies OceanMcpServerListResult;
  });

  const upsert = Effect.fn("OceanMcpServers.upsert")(function* (input: OceanMcpServerUpsertInput) {
    yield* semaphore.withPermits(1)(
      Effect.gen(function* () {
        const state = yield* readState();
        const message = validationMessage(input);
        if (message !== undefined) return yield* fail(message);
        const existing = state.readable[input.name];
        if (input.mode === "create" && existing !== undefined) {
          return yield* fail(`A server named ${input.name} already exists.`);
        }
        if (input.mode === "update" && existing === undefined) {
          return yield* fail("No MCP server is named exactly that.");
        }
        if (input.name === BUILT_IN_NAME) {
          if (
            input.url !== undefined ||
            input.command !== undefined ||
            input.args !== undefined ||
            input.env !== undefined
          ) {
            return yield* fail("obscura is managed by Ocean; only its enabled setting can change.");
          }
          if (existing === undefined) {
            return yield* fail("obscura is managed by Ocean and has no server entry to change.");
          }
          state.servers[input.name] = { ...existing, enabled: input.enabled };
        } else {
          const env =
            input.env === undefined
              ? existing?.env
              : Object.keys(input.env).length === 0
                ? undefined
                : input.env;
          state.servers[input.name] = {
            ...(input.url === undefined ? {} : { url: input.url.trim() }),
            ...(input.command === undefined ? {} : { command: input.command }),
            args: input.command === undefined ? [] : [...(input.args ?? [])],
            ...(env === undefined ? {} : { env }),
            enabled: input.enabled,
          };
        }
        yield* save(state);
      }),
    );
    return yield* list();
  });

  const remove = Effect.fn("OceanMcpServers.remove")(function* (input: OceanMcpServerRemoveInput) {
    yield* semaphore.withPermits(1)(
      Effect.gen(function* () {
        const state = yield* readState();
        if (input.name === BUILT_IN_NAME) {
          return yield* fail("obscura is managed by Ocean and cannot be removed.");
        }
        if (state.servers[input.name] === undefined) {
          return yield* fail("No MCP server is named exactly that.");
        }
        delete state.servers[input.name];
        yield* save(state, [input.name]);
      }),
    );
    return yield* list();
  });

  return OceanMcpServers.of({ list: list(), upsert, remove });
});

export const layer = Layer.effect(OceanMcpServers, make);
