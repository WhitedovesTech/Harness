import { describe, expect, it } from "@effect/vitest";

import { normalizeAnthropicStream } from "./anthropic.ts";
import { normalizeOpenAiStream } from "./openai.ts";
import { parseSse } from "./sse.ts";
import type { StreamEvent } from "./types.ts";

async function* chunks(...parts: Array<string>): AsyncGenerator<Uint8Array> {
  const encoder = new TextEncoder();
  for (const part of parts) yield encoder.encode(part);
}

const collect = async <T>(source: AsyncIterable<T>) => {
  const out: Array<T> = [];
  for await (const item of source) out.push(item);
  return out;
};

async function* payloads(frames: ReadonlyArray<unknown>) {
  for (const frame of frames) yield typeof frame === "string" ? frame : JSON.stringify(frame);
}

describe("parseSse", () => {
  it("joins data lines, ignores comments and survives chunk, CRLF and UTF-8 splits", async () => {
    const bytes = new TextEncoder().encode(
      'event: ping\r\n: keep-alive\r\ndata: {"a":"é"}\r\ndata: more\r\n\r\ndata: last',
    );
    // Split inside the two-byte "é" and between \r and \n.
    const cut = bytes.indexOf(0xc3) + 1;
    const body = (async function* () {
      yield bytes.slice(0, cut);
      yield bytes.slice(cut, bytes.length - 4);
      yield bytes.slice(bytes.length - 4);
    })();
    expect(await collect(parseSse(body))).toEqual([
      { event: "ping", data: '{"a":"é"}\nmore' },
      { event: undefined, data: "last" },
    ]);
  });

  it("splits events on a bare \\r and trims one leading space only", async () => {
    expect(await collect(parseSse(chunks("data:  x\r\r", "data: y\n\n")))).toEqual([
      { event: undefined, data: " x" },
      { event: undefined, data: "y" },
    ]);
  });
});

describe("OpenAI-compatible stream", () => {
  it("assembles text, reasoning, fragmented parallel tool calls and usage", async () => {
    const events = await collect(
      normalizeOpenAiStream(
        payloads([
          { choices: [{ delta: { reasoning_content: "hm" } }] },
          { choices: [{ delta: { content: "Hel" } }] },
          { choices: [{ delta: { content: "lo" } }] },
          {
            choices: [
              {
                delta: {
                  tool_calls: [
                    { index: 0, id: "call_a", function: { name: "bash", arguments: "" } },
                    { index: 1, id: "call_b", function: { name: "read_file", arguments: '{"pa' } },
                  ],
                },
              },
            ],
          },
          {
            choices: [
              {
                delta: {
                  tool_calls: [
                    { index: 0, function: { arguments: '{"command":"ls"}' } },
                    { index: 1, function: { arguments: 'th":"a.txt"}' } },
                  ],
                },
              },
            ],
          },
          { choices: [{ delta: {}, finish_reason: "tool_calls" }] },
          { choices: [], usage: { prompt_tokens: 12, completion_tokens: 5 } },
          "[DONE]",
        ]),
      ),
    );
    expect(events).toEqual<Array<StreamEvent>>([
      { type: "reasoning", delta: "hm" },
      { type: "text", delta: "Hel" },
      { type: "text", delta: "lo" },
      { type: "usage", inputTokens: 12, outputTokens: 5 },
      { type: "tool_call", call: { id: "call_a", name: "bash", arguments: '{"command":"ls"}' } },
      {
        type: "tool_call",
        call: { id: "call_b", name: "read_file", arguments: '{"path":"a.txt"}' },
      },
      { type: "done", stopReason: "tool_calls" },
    ]);
  });

  it("surfaces an in-stream error", async () => {
    await expect(
      collect(normalizeOpenAiStream(payloads([{ error: { message: "overloaded" } }]))),
    ).rejects.toThrow("overloaded");
  });
});

describe("Anthropic stream", () => {
  it("assembles text, thinking, tool_use input fragments and usage", async () => {
    const frames = [
      { type: "message_start", message: { usage: { input_tokens: 30, output_tokens: 1 } } },
      { type: "content_block_start", index: 0, content_block: { type: "thinking" } },
      {
        type: "content_block_delta",
        index: 0,
        delta: { type: "thinking_delta", thinking: "plan" },
      },
      { type: "content_block_stop", index: 0 },
      { type: "content_block_start", index: 1, content_block: { type: "text", text: "" } },
      { type: "content_block_delta", index: 1, delta: { type: "text_delta", text: "Running" } },
      { type: "content_block_stop", index: 1 },
      {
        type: "content_block_start",
        index: 2,
        content_block: { type: "tool_use", id: "toolu_1", name: "bash", input: {} },
      },
      {
        type: "content_block_delta",
        index: 2,
        delta: { type: "input_json_delta", partial_json: '{"comm' },
      },
      {
        type: "content_block_delta",
        index: 2,
        delta: { type: "input_json_delta", partial_json: 'and":"ls"}' },
      },
      { type: "content_block_stop", index: 2 },
      { type: "message_delta", delta: { stop_reason: "tool_use" }, usage: { output_tokens: 18 } },
      { type: "message_stop" },
    ];
    async function* messages() {
      for (const frame of frames) yield { event: frame.type, data: JSON.stringify(frame) };
    }
    expect(await collect(normalizeAnthropicStream(messages()))).toEqual<Array<StreamEvent>>([
      { type: "reasoning", delta: "plan" },
      { type: "text", delta: "Running" },
      { type: "tool_call", call: { id: "toolu_1", name: "bash", arguments: '{"command":"ls"}' } },
      { type: "usage", inputTokens: 30, outputTokens: 18 },
      { type: "done", stopReason: "tool_calls" },
    ]);
  });
});
