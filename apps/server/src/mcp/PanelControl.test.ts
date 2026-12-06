import { ThreadId } from "@ocean/contracts";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";

import * as PanelControl from "./PanelControl.ts";

it.effect("waits for the viewing session to acknowledge its panel command", () =>
  Effect.gen(function* () {
    const panel = yield* PanelControl.PanelControl;
    const threadId = ThreadId.make("thread");
    const noViewer = yield* Effect.flip(panel.control(threadId, { action: "open" }));
    expect(noViewer.message).toContain("Open this thread");

    yield* Stream.runForEach(panel.subscribe("viewer", threadId), ({ requestId, command }) =>
      Effect.gen(function* () {
        expect(command).toEqual({ action: "select_tab", tab: "files" });
        yield* panel.respond("other-session", { requestId, applied: false });
        yield* panel.respond("viewer", { requestId, applied: true });
      }),
    ).pipe(Effect.forkScoped({ startImmediately: true }));
    yield* panel.control(threadId, { action: "select_tab", tab: "files" });
  }).pipe(Effect.provide(PanelControl.layer)),
);
