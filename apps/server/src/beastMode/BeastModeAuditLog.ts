import { BeastModeAuditEntry } from "@ocean/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import * as ServerConfig from "../config.ts";

/** Entries kept. The file is rewritten to this many once it holds twice as many. */
const AUDIT_LOG_CAP = 500;

const decodeLine = Schema.decodeUnknownOption(Schema.fromJsonString(BeastModeAuditEntry));
const encodeLine = Schema.encodeSync(Schema.fromJsonString(BeastModeAuditEntry));

/**
 * Every Beast Mode action, denied ones too, as one JSON line each. Entries carry arguments with
 * typed text already reduced to its length, so this file never holds what the user typed.
 */
export const makeAuditLog = Effect.fn("BeastModeAuditLog.make")(function* (
  cap: number = AUDIT_LOG_CAP,
) {
  const config = yield* ServerConfig.ServerConfig;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const file = path.join(config.stateDir, "beast-mode", "audit.jsonl");
  const lock = yield* Semaphore.make(1);

  const loaded = yield* fileSystem.readFileString(file).pipe(
    Effect.map((text) =>
      text.split("\n").flatMap((line) => {
        const entry = line.trim() === "" ? Option.none() : decodeLine(line);
        return Option.isSome(entry) ? [entry.value] : [];
      }),
    ),
    Effect.orElseSucceed((): ReadonlyArray<BeastModeAuditEntry> => []),
  );
  const entries = yield* Ref.make(loaded.slice(-cap));
  const fileLines = yield* Ref.make(loaded.length);

  const write = (flag: "a" | "w", text: string) =>
    fileSystem
      .makeDirectory(path.dirname(file), { recursive: true })
      .pipe(Effect.andThen(fileSystem.writeFileString(file, text, { flag })));

  const append = (entry: BeastModeAuditEntry) =>
    lock
      .withPermits(1)(
        Effect.gen(function* () {
          const next = [...(yield* Ref.get(entries)), entry].slice(-cap);
          yield* Ref.set(entries, next);
          const lines = (yield* Ref.get(fileLines)) + 1;
          if (lines > cap * 2) {
            yield* write("w", next.map((item) => `${encodeLine(item)}\n`).join(""));
            yield* Ref.set(fileLines, next.length);
          } else {
            yield* write("a", `${encodeLine(entry)}\n`);
            yield* Ref.set(fileLines, lines);
          }
        }),
      )
      .pipe(
        // A log that cannot be written must not stop the action it records, but it must be seen.
        Effect.catch((cause) =>
          Effect.logWarning("Could not write the Beast Mode audit log", cause),
        ),
      );

  const recent = (limit: number) =>
    Ref.get(entries).pipe(
      Effect.map((all) => ({ entries: all.slice(-limit).reverse(), total: all.length })),
    );

  return { append, recent, file };
});
