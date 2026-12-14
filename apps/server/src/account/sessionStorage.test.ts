import { it } from "@effect/vitest";
import { AccountError } from "@ocean/contracts/account";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { expect } from "vite-plus/test";
import * as HostProcess from "@ocean/shared/HostProcess";
import { spawnPiped } from "../process/SpawnWorker.ts";
import { makeSessionStorage, pipeCommand, type sessionStoreBackend } from "./sessionStorage.ts";

const address = "https://control.example.test";
const now = Date.parse("2026-01-01T00:00:00.000Z");
const value = {
  address,
  session: {
    token: "A".repeat(43),
    expiresAt: "2030-01-01T00:00:00.000Z",
    user: {
      id: "22222222-2222-4222-8222-222222222222",
      email: "alice@example.test",
      createdAt: "2026-01-01T00:00:00.000Z",
    },
  },
  vaultKey: "B".repeat(42) + "A",
};
const legacyFile = "control-session";
const resumeFile = "control-session-resume";

function fixture(platform: string) {
  const disk = new Map<string, Uint8Array>();
  const legacyBlob = Uint8Array.of(1, 2, 3);
  let credential: Buffer | undefined;
  let accessible = true;
  const unavailable = new AccountError({ code: "unavailable" });
  const backend = {
    get: () =>
      Effect.suspend(() =>
        accessible
          ? Effect.succeed(Option.fromUndefinedOr(credential && Buffer.from(credential)))
          : Effect.fail(unavailable),
      ),
    set: (bytes: Uint8Array) =>
      Effect.suspend(() =>
        accessible
          ? Effect.sync(() => {
              credential = Buffer.from(bytes);
            })
          : Effect.fail(unavailable),
      ),
    remove: () =>
      Effect.suspend(() =>
        accessible
          ? Effect.sync(() => {
              credential = undefined;
            })
          : Effect.fail(unavailable),
      ),
    unprotectLegacy: (bytes: Uint8Array) =>
      Effect.sync(() => {
        expect(bytes).toEqual(legacyBlob);
        return Option.some(Buffer.from(JSON.stringify(value)));
      }),
  } satisfies ReturnType<typeof sessionStoreBackend>;
  const files = {
    get: (name: string) => Effect.sync(() => Option.fromUndefinedOr(disk.get(name))),
    set: (name: string, bytes: Uint8Array) =>
      Effect.sync(() => {
        disk.set(name, bytes);
      }),
    remove: (name: string) =>
      Effect.sync(() => {
        disk.delete(name);
      }),
  };
  return {
    disk,
    legacyBlob,
    backend,
    open: () => makeSessionStorage(files, backend, platform),
    setAccessible: (next: boolean) => {
      accessible = next;
    },
  };
}

it.effect("restores a credential after restart and deletes it on sign-out", () =>
  Effect.gen(function* () {
    const { disk, open, backend } = fixture("linux");
    yield* open().save(value);
    expect([...disk.entries()]).toEqual([[resumeFile, Uint8Array.of(1)]]);
    const restarted = open();
    expect(yield* restarted.load(address, now)).toEqual(Option.some(value));
    yield* restarted.clear;
    expect(yield* backend.get()).toEqual(Option.none());
    expect(yield* open().load(address, now)).toEqual(Option.none());
  }),
);

it.effect("moves a Windows DPAPI session into the keyring before deleting the legacy file", () =>
  Effect.gen(function* () {
    const { disk, legacyBlob, open, setAccessible } = fixture("win32");
    disk.set(legacyFile, legacyBlob);
    expect(yield* open().load(address, now)).toEqual(Option.some(value));
    expect(disk.has(legacyFile)).toBe(false);
    expect(yield* open().load(address, now)).toEqual(Option.some(value));

    setAccessible(false);
    const fallback = open();
    expect(yield* fallback.load(address, now)).toEqual(Option.none());
    yield* fallback.save(value);
    expect(fallback.isAvailable()).toBe(false);
    expect(disk.size).toBe(0);
    yield* fallback.clear;

    setAccessible(true);
    expect(yield* open().load(address, now)).toEqual(Option.none());
  }),
);

it.effect("deletes a legacy plaintext file and saves nothing when the keyring is unavailable", () =>
  Effect.gen(function* () {
    const { disk, open, setAccessible } = fixture("linux");
    disk.set(legacyFile, Buffer.from(JSON.stringify(value)));
    setAccessible(false);
    const fallback = open();
    expect(yield* fallback.load(address, now)).toEqual(Option.none());
    yield* fallback.save(value);
    expect(fallback.isAvailable()).toBe(false);
    expect(disk.size).toBe(0);
    expect(yield* open().load(address, now)).toEqual(Option.none());
  }),
);

it.effect("disables resume even if the keyring locks before credential deletion", () =>
  Effect.gen(function* () {
    const { disk, open, setAccessible, backend } = fixture("darwin");
    const running = open();
    yield* running.save(value);
    setAccessible(false);
    expect(yield* running.clear.pipe(Effect.isFailure)).toBe(true);
    expect(disk.has(resumeFile)).toBe(false);

    setAccessible(true);
    expect(yield* open().load(address, now)).toEqual(Option.none());
    expect(yield* backend.get()).toEqual(Option.none());
  }),
);

// A helper's stdout stays open while a sibling launched at the same moment inherits it on Windows,
// so the helper must complete on exit and output alone, not wait for the sibling to close the pipe.
it.live("reads the helper while a sibling launched through the worker is still running", () =>
  Effect.gen(function* () {
    const platform = HostProcess.Platform.defaultValue();
    const helper = (mode: "none" | "payload") =>
      pipeCommand(platform, process.execPath, [
        "-e",
        'if (process.argv[1] === "none") process.exit(2); process.stdout.write("payload");',
        mode,
      ]);
    for (let round = 0; round < 10; round++) {
      const sibling = spawnPiped(process.execPath, ["-e", "process.stdin.resume()"], {
        windowsHide: true,
      });
      const exited = new Promise<void>((resolve) => sibling.once("exit", () => resolve()));
      const none = yield* helper("none").pipe(Effect.timeout("10 seconds"));
      const payload = yield* helper("payload").pipe(Effect.timeout("10 seconds"));
      expect(Option.isNone(none)).toBe(true);
      expect(Option.getOrUndefined(payload)?.toString()).toBe("payload");
      expect(sibling.exitCode).toBeNull();
      sibling.kill();
      yield* Effect.promise(() => exited);
    }
  }),
);
