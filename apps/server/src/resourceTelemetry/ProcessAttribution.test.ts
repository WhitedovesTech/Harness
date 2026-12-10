import { ThreadId } from "@ocean/contracts";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import * as ProcessAttribution from "./ProcessAttribution.ts";

describe("ProcessAttribution", () => {
  it.effect("registers roots synchronously and unregisters only its own entry", () =>
    Effect.gen(function* () {
      const attribution = yield* ProcessAttribution.ProcessAttribution;
      const threadA = ThreadId.make("thread-a");
      const threadB = ThreadId.make("thread-b");

      const unregisterA = attribution.register({ pid: 200, threadId: threadA });
      // A second registration for the same live pid does not replace the first root.
      attribution.register({ pid: 200, threadId: threadB });
      attribution.register({ pid: 300, threadId: threadB });

      expect(yield* attribution.snapshot).toEqual([
        { pid: 200, threadId: threadA },
        { pid: 300, threadId: threadB },
      ]);

      unregisterA();
      unregisterA();
      expect(yield* attribution.snapshot).toEqual([{ pid: 300, threadId: threadB }]);
    }).pipe(Effect.provide(ProcessAttribution.layer)),
  );
});
