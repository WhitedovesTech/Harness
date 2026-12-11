import { DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS } from "@ocean/contracts";
import { expect, it, vi } from "vite-plus/test";
import { SPEECH_STREAM_MAX_QUEUED_BYTES, type SpeechStreamEvent } from "@ocean/contracts";
import { openSpeechStream } from "./stream.ts";

class TestSocket extends EventTarget {
  sent: (string | Uint8Array)[] = [];
  closed = false;
  send(data: string | Uint8Array) {
    this.sent.push(data);
  }
  close() {
    this.closed = true;
    this.dispatchEvent(new Event("close"));
  }
  receive(event: SpeechStreamEvent) {
    this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify(event) }));
  }
}

function connect(bufferedAudio?: Float32Array, canSend = () => true) {
  const socket = new TestSocket();
  const abort = new AbortController();
  const onText = vi.fn();
  const onError = vi.fn();
  const stream = openSpeechStream({
    url: "wss://environment.test/ws/voice",
    options: DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS,
    signal: abort.signal,
    canSend,
    onText,
    onError,
    createSocket: () => socket as unknown as WebSocket,
  });
  socket.dispatchEvent(new Event("open"));
  expect(JSON.parse(socket.sent.shift() as string)).toEqual({
    type: "start",
    options: DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS,
  });
  if (bufferedAudio) {
    stream.feed(bufferedAudio);
    // Sent right after the start command, without waiting for "ready": the bounded
    // in-flight window overlaps the first transfer with upstream setup.
    expect(socket.sent).toHaveLength(1);
  }
  socket.receive({ type: "ready" });
  return { socket, abort, onText, onError, stream };
}

it("drains ordered PCM before finishing and replaces tentative hypotheses", async () => {
  const { socket, stream, onText } = connect(new Float32Array([0.1]));
  stream.feed(new Float32Array([0.2]));
  const final = stream.finish();
  expect(socket.sent).toHaveLength(2);
  socket.receive({ type: "update", revision: 1, text: { committed: "hello ", tentative: "were" } });
  expect(socket.sent).toHaveLength(2);
  expect(new Float32Array((socket.sent[1] as Uint8Array).slice().buffer)[0]).toBeCloseTo(0.2);
  socket.receive({
    type: "update",
    revision: 2,
    text: { committed: "hello ", tentative: "world" },
  });
  expect(socket.sent[2]).toBe('{"type":"finish"}');
  expect(onText.mock.calls.map(([text]) => text)).toEqual([
    { committed: "hello ", tentative: "were" },
    { committed: "hello ", tentative: "world" },
  ]);
  socket.receive({ type: "finished", text: "hello world" });
  await expect(final).resolves.toBe("hello world");
  expect(socket.closed).toBe(true);
});

it("rejects recordings beyond the duration limit", async () => {
  const { socket, stream, onError } = connect();
  stream.feed(new Float32Array(SPEECH_STREAM_MAX_QUEUED_BYTES / 4 + 1));
  await expect(stream.finish()).rejects.toThrow("limited to five minutes");
  expect(onError).toHaveBeenCalledOnce();
  expect(socket.sent).toHaveLength(0);
  expect(socket.closed).toBe(true);
});

it.each(["cancel", "revoke"])("does not send queued frames after %s", async (action) => {
  let allowed = true;
  const { socket, stream, abort, onText } = connect(undefined, () => allowed);
  stream.feed(new Float32Array([0.1]));
  stream.feed(new Float32Array([0.2]));
  stream.feed(new Float32Array([0.3]));
  if (action === "cancel") abort.abort();
  else allowed = false;
  socket.receive({ type: "update", revision: 1, text: { committed: "late", tentative: "" } });
  expect(socket.sent).toHaveLength(2);
  expect(onText).not.toHaveBeenCalled();
  await expect(stream.finish()).rejects.toThrow(action === "cancel" ? "cancelled" : "revoked");
});

it("fails on disconnect and times out stalled inference", async () => {
  vi.useFakeTimers();
  try {
    const first = connect();
    first.socket.close();
    await expect(first.stream.finish()).rejects.toThrow("connection closed");
    const second = connect();
    second.stream.feed(new Float32Array([0.1]));
    await vi.advanceTimersByTimeAsync(120_000);
    await expect(second.stream.finish()).rejects.toThrow("stopped responding");
    expect(second.socket.closed).toBe(true);
  } finally {
    vi.useRealTimers();
  }
});

it("sends the bounded in-flight window before ready, in order, without sending before open", async () => {
  const socket = new TestSocket();
  const abort = new AbortController();
  const onReady = vi.fn();
  const onError = vi.fn();
  const stream = openSpeechStream({
    url: "wss://environment.test/ws/voice",
    options: DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS,
    provider: "gemini",
    signal: abort.signal,
    canSend: () => true,
    onReady,
    onText: vi.fn(),
    onError,
    createSocket: () => socket as unknown as WebSocket,
  });
  const pcm = (sent: string | Uint8Array) =>
    new Float32Array((sent as Uint8Array).slice().buffer)[0];

  stream.feed(new Float32Array([0.1]));
  expect(socket.sent).toHaveLength(0);

  socket.dispatchEvent(new Event("open"));
  expect(JSON.parse(socket.sent[0] as string)).toMatchObject({ type: "start", provider: "gemini" });
  // The chunk queued before open goes out with the start command, before "ready".
  expect(socket.sent).toHaveLength(2);
  expect(pcm(socket.sent[1]!)).toBeCloseTo(0.1);
  expect(onReady).not.toHaveBeenCalled();

  stream.feed(new Float32Array([0.2]));
  stream.feed(new Float32Array([0.3]));
  // Only two chunks may be in flight before an acknowledgement.
  expect(socket.sent).toHaveLength(3);

  socket.receive({ type: "ready" });
  expect(onReady).toHaveBeenCalledOnce();
  expect(socket.sent).toHaveLength(3);

  const final = stream.finish();
  socket.receive({ type: "update", revision: 1, text: null });
  expect(socket.sent).toHaveLength(4);
  expect(pcm(socket.sent[3]!)).toBeCloseTo(0.3);
  socket.receive({ type: "update", revision: 2, text: null });
  expect(socket.sent).toHaveLength(4);
  socket.receive({ type: "update", revision: 3, text: null });
  expect(socket.sent[4]).toBe('{"type":"finish"}');
  socket.receive({ type: "finished", text: "done" });
  await expect(final).resolves.toBe("done");
  expect(onError).not.toHaveBeenCalled();
});

it("does not send start or queued audio when consent is revoked at open", async () => {
  const socket = new TestSocket();
  const abort = new AbortController();
  const onError = vi.fn();
  const stream = openSpeechStream({
    url: "wss://environment.test/ws/voice",
    options: DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS,
    provider: "gemini",
    signal: abort.signal,
    canSend: () => false,
    onText: vi.fn(),
    onError,
    createSocket: () => socket as unknown as WebSocket,
  });
  stream.feed(new Float32Array([0.1]));
  socket.dispatchEvent(new Event("open"));
  expect(socket.sent).toHaveLength(0);
  await expect(stream.finish()).rejects.toThrow("revoked");
  expect(onError).toHaveBeenCalledOnce();
});

it("sends cloud provider on start, fires onReady, and handles pushed transcript updates", async () => {
  const socket = new TestSocket();
  const abort = new AbortController();
  const onReady = vi.fn();
  const onText = vi.fn();
  const onError = vi.fn();
  const stream = openSpeechStream({
    url: "wss://environment.test/ws/voice",
    options: DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS,
    provider: "gemini",
    signal: abort.signal,
    canSend: () => true,
    onReady,
    onText,
    onError,
    createSocket: () => socket as unknown as WebSocket,
  });
  socket.dispatchEvent(new Event("open"));
  expect(JSON.parse(socket.sent.shift() as string)).toEqual({
    type: "start",
    provider: "gemini",
    options: DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS,
  });
  expect(onReady).not.toHaveBeenCalled();
  socket.receive({ type: "ready" });
  expect(onReady).toHaveBeenCalledOnce();

  stream.feed(new Float32Array([0.1]));
  const final = stream.finish();
  socket.receive({ type: "update", revision: 1, text: null });
  socket.receive({ type: "transcript", text: { committed: "", tentative: "hel" } });
  socket.receive({ type: "transcript", text: { committed: "hello ", tentative: "world" } });
  socket.receive({ type: "finished", text: "hello world" });

  expect(onText.mock.calls.map(([text]) => text)).toEqual([
    { committed: "", tentative: "hel" },
    { committed: "hello ", tentative: "world" },
  ]);
  await expect(final).resolves.toBe("hello world");
  expect(onError).not.toHaveBeenCalled();
});
