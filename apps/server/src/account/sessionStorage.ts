// @effect-diagnostics-next-line nodeBuiltinImport:off -- Run the OS credential helper with private pipes.
import * as NodeChildProcess from "node:child_process";
import { AccountError } from "@ocean/contracts/account";
import { ControlApi } from "@ocean/contracts/control";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type { ServerSecretStore } from "../auth/ServerSecretStore.ts";
import { spawnPiped } from "../process/SpawnWorker.ts";

const legacyFile = "control-session";
const resumeFile = "control-session-resume";
const StoredSession = Schema.fromJsonString(
  Schema.Struct({
    address: Schema.String,
    session: ControlApi.login.output,
    vaultKey: Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/)),
  }),
);
const decode = Schema.decodeEffect(StoredSession);
const encode = Schema.encodeEffect(StoredSession);
const unavailable = () => new AccountError({ code: "unavailable" });

export function pipeCommand(
  platform: NodeJS.Platform,
  command: string,
  args: string[],
  input?: Uint8Array,
) {
  return Effect.tryPromise({
    try: (signal) =>
      new Promise<Option.Option<Buffer>>((resolve, reject) => {
        const options = {
          windowsHide: true,
          signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
        };
        // A direct Windows spawn can run beside a worker's launch and hand the worker's child this
        // helper's stdout, which then never reaches EOF. Launch through the spawn lock instead.
        const child =
          platform === "win32"
            ? spawnPiped(command, args, options)
            : NodeChildProcess.spawn(command, args, {
                ...options,
                stdio: ["pipe", "pipe", "ignore"],
              });
        const chunks: Buffer[] = [];
        let size = 0;
        child.stdout.on("data", (chunk: Buffer) => {
          size += chunk.length;
          if (size <= 8192) chunks.push(chunk);
          else {
            chunk.fill(0);
            child.kill();
          }
        });
        child.on("error", reject);
        child.stdin.on("error", reject);
        child.stdout.on("error", reject);
        // `close` waits for stderr too, and the helper's diagnostics are not used.
        child.stderr?.on("error", reject);
        child.stderr?.resume();
        child.on("close", (code) => {
          try {
            if (code === 2 && size === 0) resolve(Option.none());
            else if (code === 0 && size <= 8192) resolve(Option.some(Buffer.concat(chunks, size)));
            else reject(unavailable());
          } finally {
            for (const chunk of chunks) chunk.fill(0);
          }
        });
        child.stdin.end(input);
      }),
    catch: unavailable,
  });
}

export function sessionStoreBackend(
  executable: string | undefined,
  slot: string,
  platform: NodeJS.Platform,
) {
  // The standalone Windows CLI can consume an existing DPAPI file even without the desktop helper.
  const legacyScript =
    "Add-Type -AssemblyName System.Security; $data = [Convert]::FromBase64String([Console]::In.ReadToEnd()); [Console]::Write([Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Unprotect($data, $null, [Security.Cryptography.DataProtectionScope]::CurrentUser)))";
  const run = (operation: string, input?: Uint8Array) =>
    executable
      ? pipeCommand(platform, executable, ["--account-secure-store", operation, slot], input)
      : Effect.fail(unavailable());
  const write = (operation: "set" | "delete", input?: Uint8Array) =>
    run(operation, input).pipe(
      Effect.flatMap((result) =>
        Option.isSome(result) ? Effect.void : Effect.fail(unavailable()),
      ),
    );
  return {
    get: () => run("get"),
    set: (bytes: Uint8Array) => write("set", bytes),
    remove: () => write("delete"),
    unprotectLegacy: (bytes: Uint8Array) =>
      executable
        ? run("unprotect-legacy", bytes)
        : pipeCommand(
            platform,
            "powershell.exe",
            ["-NoProfile", "-NonInteractive", "-Command", legacyScript],
            Buffer.from(Buffer.from(bytes).toString("base64"), "ascii"),
          ).pipe(
            Effect.map(
              Option.map((result) => {
                const plaintext = Buffer.from(result.toString("ascii"), "base64");
                result.fill(0);
                return plaintext;
              }),
            ),
          ),
  };
}

export function makeSessionStorage(
  files: Pick<ServerSecretStore["Service"], "get" | "set" | "remove">,
  backend: ReturnType<typeof sessionStoreBackend>,
  platform: string,
) {
  let available = false;
  let hasCredential = false;
  const removeLegacy = files.remove(legacyFile).pipe(Effect.mapError(unavailable));
  const forget = files.remove(resumeFile).pipe(Effect.mapError(unavailable));
  const deleteCredential = backend.remove().pipe(
    Effect.tap(() =>
      Effect.sync(() => {
        hasCredential = false;
      }),
    ),
  );
  const persist = Effect.fnUntraced(function* (value: typeof StoredSession.Type) {
    // A failed write must not let an older credential restore the previous session.
    yield* forget;
    const bytes = Buffer.from(yield* encode(value).pipe(Effect.mapError(unavailable)));
    available = yield* backend
      .set(bytes)
      .pipe(Effect.ensuring(Effect.sync(() => bytes.fill(0))), Effect.isSuccess);
    if (!available) {
      if (hasCredential) yield* deleteCredential.pipe(Effect.ignore);
      yield* Effect.logWarning(
        "OS credential storage is unavailable. Sign in again after restarting Ocean.",
      );
      return;
    }
    hasCredential = true;
    yield* files.set(resumeFile, Uint8Array.of(1)).pipe(
      Effect.mapError(unavailable),
      Effect.tapError(() => deleteCredential.pipe(Effect.ignore)),
    );
  });
  const validSession = (bytes: Buffer, address: string, now: number) =>
    decode(bytes.toString("utf8")).pipe(
      Effect.ensuring(Effect.sync(() => bytes.fill(0))),
      Effect.option,
      Effect.map(
        Option.filter(
          (value) => value.address === address && Date.parse(value.session.expiresAt) > now,
        ),
      ),
    );

  return {
    isAvailable: () => available,
    load: Effect.fnUntraced(function* (address: string, now: number) {
      if (platform !== "win32") yield* removeLegacy;
      const resumable = Option.isSome(yield* files.get(resumeFile));
      const stored = yield* backend.get().pipe(Effect.option);
      available = Option.isSome(stored);
      if (Option.isSome(stored)) {
        if (Option.isSome(stored.value)) {
          hasCredential = true;
          const bytes = stored.value.value;
          const saved = yield* validSession(bytes, address, now);
          if (resumable && Option.isSome(saved)) {
            yield* removeLegacy;
            return saved;
          }
          yield* forget;
          yield* deleteCredential.pipe(Effect.ignore);
        } else if (resumable) {
          yield* forget;
        }
      }
      if (platform !== "win32") return Option.none();
      const legacy = yield* files.get(legacyFile);
      if (Option.isNone(legacy)) return Option.none();
      const plaintext = yield* backend
        .unprotectLegacy(legacy.value)
        .pipe(Effect.catch(() => Effect.succeedNone));
      if (Option.isNone(plaintext)) return Option.none();
      const saved = yield* validSession(plaintext.value, address, now);
      if (Option.isSome(saved)) yield* persist(saved.value);
      yield* removeLegacy;
      return saved;
    }),
    save: Effect.fnUntraced(function* (value: typeof StoredSession.Type) {
      yield* removeLegacy;
      yield* persist(value);
    }),
    clear: Effect.gen(function* () {
      yield* removeLegacy;
      yield* forget;
      if (hasCredential) yield* deleteCredential;
    }),
  };
}
