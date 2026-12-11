import { failOnHttpError } from "./openai.ts";
import { parseSse } from "./sse.ts";
import type {
  ChatRequest,
  Endpoint,
  Message,
  ProtocolClient,
  StopReason,
  StreamEvent,
} from "./types.ts";

const ANTHROPIC_VERSION = "2023-06-01";
export const DEFAULT_ANTHROPIC_MAX_TOKENS = 8192;

const parseJsonObject = (text: string): Record<string, unknown> => {
  try {
    const value: unknown = JSON.parse(text);
    return value !== null && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
};

/** Consecutive tool results share one user message, as the API requires. */
export const toAnthropicMessages = (
  messages: ReadonlyArray<Message>,
): Array<Record<string, unknown>> => {
  const out: Array<{ role: string; content: Array<Record<string, unknown>> }> = [];
  const push = (role: string, block: Record<string, unknown>) => {
    const last = out[out.length - 1];
    if (last && last.role === role && role === "user") last.content.push(block);
    else out.push({ role, content: [block] });
  };
  for (const message of messages) {
    if (message.role === "user") {
      push("user", { type: "text", text: message.text });
    } else if (message.role === "assistant") {
      const content: Array<Record<string, unknown>> = [];
      if (message.text !== "") content.push({ type: "text", text: message.text });
      for (const call of message.toolCalls) {
        content.push({
          type: "tool_use",
          id: call.id,
          name: call.name,
          input: parseJsonObject(call.arguments),
        });
      }
      if (content.length > 0) out.push({ role: "assistant", content });
    } else {
      push("user", {
        type: "tool_result",
        tool_use_id: message.toolCallId,
        content: message.content,
        ...(message.isError ? { is_error: true } : {}),
      });
    }
  }
  return out;
};

export const buildAnthropicBody = (request: ChatRequest): Record<string, unknown> => ({
  model: request.model,
  max_tokens: request.maxOutputTokens ?? DEFAULT_ANTHROPIC_MAX_TOKENS,
  stream: true,
  ...(request.system ? { system: request.system } : {}),
  messages: toAnthropicMessages(request.messages),
  ...(request.tools.length > 0
    ? {
        tools: request.tools.map((tool) => ({
          name: tool.name,
          description: tool.description,
          input_schema: tool.inputSchema,
        })),
      }
    : {}),
});

const stopReason = (reason: string | undefined): StopReason =>
  reason === "end_turn" || reason === "stop_sequence"
    ? "stop"
    : reason === "tool_use"
      ? "tool_calls"
      : reason === "max_tokens"
        ? "length"
        : "other";

interface Block {
  type: string;
  id: string;
  name: string;
  json: string;
}

export async function* normalizeAnthropicStream(
  messages: AsyncIterable<{ readonly event: string | undefined; readonly data: string }>,
): AsyncGenerator<StreamEvent, void, undefined> {
  const blocks = new Map<number, Block>();
  let inputTokens: number | undefined;
  let outputTokens: number | undefined;
  let reason: string | undefined;
  for await (const message of messages) {
    let data: any;
    try {
      data = JSON.parse(message.data);
    } catch {
      continue;
    }
    switch (data?.type ?? message.event) {
      case "message_start":
        inputTokens = data.message?.usage?.input_tokens;
        outputTokens = data.message?.usage?.output_tokens;
        break;
      case "content_block_start": {
        const block = data.content_block ?? {};
        blocks.set(data.index, {
          type: block.type ?? "",
          id: block.id ?? "",
          name: block.name ?? "",
          json: "",
        });
        break;
      }
      case "content_block_delta": {
        const delta = data.delta ?? {};
        if (delta.type === "text_delta" && delta.text) {
          yield { type: "text", delta: delta.text };
        } else if (delta.type === "thinking_delta" && delta.thinking) {
          yield { type: "reasoning", delta: delta.thinking };
        } else if (delta.type === "input_json_delta") {
          const block = blocks.get(data.index);
          if (block) block.json += delta.partial_json ?? "";
        }
        break;
      }
      case "content_block_stop": {
        const block = blocks.get(data.index);
        blocks.delete(data.index);
        if (block?.type === "tool_use") {
          yield {
            type: "tool_call",
            call: {
              id: block.id,
              name: block.name,
              arguments: block.json === "" ? "{}" : block.json,
            },
          };
        }
        break;
      }
      case "message_delta":
        reason = data.delta?.stop_reason ?? reason;
        if (data.usage?.output_tokens !== undefined) outputTokens = data.usage.output_tokens;
        if (data.usage?.input_tokens !== undefined) inputTokens = data.usage.input_tokens;
        break;
      case "error":
        throw new Error(data.error?.message ?? "Provider error");
    }
  }
  yield { type: "usage", inputTokens, outputTokens };
  yield { type: "done", stopReason: stopReason(reason) };
}

const headers = (endpoint: Endpoint): Record<string, string> => ({
  "anthropic-version": ANTHROPIC_VERSION,
  ...(endpoint.apiKey ? { "x-api-key": endpoint.apiKey } : {}),
});

export const anthropicClient: ProtocolClient = {
  async *stream(endpoint, request, signal) {
    const response = await (endpoint.fetch ?? fetch)(`${endpoint.baseUrl}/messages`, {
      method: "POST",
      headers: { "content-type": "application/json", ...headers(endpoint) },
      body: JSON.stringify(buildAnthropicBody(request)),
      signal,
      redirect: "error",
    });
    await failOnHttpError(response, endpoint.apiKey);
    if (!response.body) return;
    yield* normalizeAnthropicStream(parseSse(response.body as AsyncIterable<Uint8Array>));
  },
  async listModels(endpoint, signal) {
    const response = await (endpoint.fetch ?? fetch)(`${endpoint.baseUrl}/models?limit=1000`, {
      headers: headers(endpoint),
      signal,
      redirect: "error",
    });
    await failOnHttpError(response, endpoint.apiKey);
    const json: any = await response.json();
    const entries: Array<any> = Array.isArray(json?.data) ? json.data : [];
    return entries.flatMap((entry) => (typeof entry?.id === "string" ? [entry.id] : []));
  },
};
