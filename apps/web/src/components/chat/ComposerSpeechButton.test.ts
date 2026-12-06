import { expect, it } from "vite-plus/test";

import { resolveSpeechPresentation } from "./ComposerSpeechButton";

it("keeps a model download below 100 percent while preparing", () => {
  const state = { phase: "preparing", error: null, errorAction: null } as const;
  expect(resolveSpeechPresentation(state, { downloaded: 995, total: 1_000 }).status).toBe(
    "Downloading model 99%",
  );
});

it("shows Connecting then Listening for live streams and Recording for batch", () => {
  expect(
    resolveSpeechPresentation(
      { phase: "preparing", error: null, errorAction: null, liveState: "connecting" },
      null,
    ),
  ).toEqual({ status: "Connecting…", active: true });
  expect(
    resolveSpeechPresentation(
      { phase: "recording", error: null, errorAction: null, liveState: "connecting" },
      null,
    ),
  ).toEqual({ status: "Connecting…", active: true });
  expect(
    resolveSpeechPresentation(
      { phase: "recording", error: null, errorAction: null, liveState: "listening" },
      null,
    ),
  ).toEqual({ status: "Listening", active: true });
  expect(
    resolveSpeechPresentation({ phase: "recording", error: null, errorAction: null }, null),
  ).toEqual({ status: "Recording", active: true });
});
