import { parseSse } from "./sse.ts";
import {
  ApiHttpError,
  redactSecret,
  type ChatRequest,
  type Endpoint,
  type Message,
  type ProtocolClient,
  type StopReason,
  type StreamEvent,
  type ToolCall,
} from "./types.ts";

const ERROR_BODY_LIMIT = 600;
let generatedCallIds = 0;

export const toOpenAiMessages = (request: ChatRequest): Array<Record<string, unknown>> => {
  const out: Array<Record<string, unknown>> = [];
  if (request.system) out.push({ role: "system", content: request.system });
  for (const message of request.messages) out.push(toOpenAiMessage(message));
  return out;
};

const toOpenAiMessage = (message: Message): Record<string, unknown> => {
  switch (message.role) {
    case "user":
      return { role: "user", content: message.text };
    case "assistant":
      return {
        role: "assistant",
        content: message.text === "" ? null : message.text,
        ...(message.toolCalls.length > 0
          ? {
              tool_calls: message.toolCalls.map((call) => ({
                id: call.id,
                type: "function",
                function: { name: call.name, arguments: call.arguments },
              })),
            }
          : {}),
      };
    case "tool":
      return { role: "tool", tool_call_id: message.toolCallId, content: message.content };
  }
};

export const buildOpenAiBody = (request: ChatRequest): Record<string, unknown> => ({
  model: request.model,
  messages: toOpenAiMessages(request),
  stream: true,
  stream_options: { include_usage: true },
  ...(request.tools.length > 0
    ? {
        tools: request.tools.map((tool) => ({
          type: "function",
          function: {
            name: tool.name,
            description: tool.description,
            parameters: tool.inputSchema,
          },
        })),
      }
    : {}),
  ...(request.maxOutputTokens === undefined ? {} : { max_tokens: request.maxOutputTokens }),
});

const stopReason = (finish: string): StopReason =>
  finish === "tool_calls" || finish === "function_call"
    ? "tool_calls"
    : finish === "stop"
      ? "stop"
      : finish === "length"
        ? "length"
        : "other";

interface PartialCall {
  id: string;
  name: string;
  arguments: string;
}

/** Turns one decoded `data:` payload stream into normalized events. */
export async function* normalizeOpenAiStream(
  payloads: AsyncIterable<string>,
): AsyncGenerator<StreamEvent, void, undefined> {
  const calls = new Map<number, PartialCall>();
  let finish: string | undefined;
  const flushCalls = function* (): Generator<StreamEvent> {
    for (const [, call] of [...calls.entries()].sort(([a], [b]) => a - b)) {
      if (call.name === "") continue;
      const toolCall: ToolCall = {
        id: call.id || `call_${++generatedCallIds}`,
        name: call.name,
        arguments: call.arguments === "" ? "{}" : call.arguments,
      };
      yield { type: "tool_call", call: toolCall };
    }
    calls.clear();
  };
  for await (const payload of payloads) {
    if (payload === "[DONE]") break;
    let chunk: any;
    try {
      chunk = JSON.parse(payload);
    } catch {
      continue;
    }
    if (chunk?.error) {
      throw new Error(
        typeof chunk.error === "string" ? chunk.error : (chunk.error.message ?? "Provider error"),
      );
    }
    if (chunk?.usage) {
      yield {
        type: "usage",
        inputTokens: chunk.usage.prompt_tokens,
        outputTokens: chunk.usage.completion_tokens,
      };
    }
    const choice = chunk?.choices?.[0];
    if (!choice) continue;
    const delta = choice.delta ?? {};
    const reasoning = delta.reasoning_content ?? delta.reasoning;
    if (typeof reasoning === "string" && reasoning !== "") {
      yield { type: "reasoning", delta: reasoning };
    }
    if (typeof delta.content === "string" && delta.content !== "") {
      yield { type: "text", delta: delta.content };
    }
    for (const call of delta.tool_calls ?? []) {
      const index: number = call.index ?? 0;
      const partial = calls.get(index) ?? { id: "", name: "", arguments: "" };
      if (call.id) partial.id = call.id;
      if (call.function?.name) partial.name += call.function.name;
      if (call.function?.arguments) partial.arguments += call.function.arguments;
      calls.set(index, partial);
    }
    if (choice.finish_reason) finish = choice.finish_reason;
  }
  yield* flushCalls();
  yield { type: "done", stopReason: finish === undefined ? "other" : stopReason(finish) };
}

const authHeaders = (endpoint: Endpoint): Record<string, string> =>
  endpoint.apiKey ? { authorization: `Bearer ${endpoint.apiKey}` } : {};

export const failOnHttpError = async (response: Response, apiKey: string): Promise<void> => {
  if (response.ok) return;
  const body = redactSecret((await response.text().catch(() => "")).trim(), apiKey);
  throw new ApiHttpError({ status: response.status, body: body.slice(0, ERROR_BODY_LIMIT) });
};

async function* sseData(response: Response): AsyncGenerator<string> {
  if (!response.body) return;
  for await (const message of parseSse(response.body as AsyncIterable<Uint8Array>)) {
    yield message.data;
  }
}

export const openAiClient: ProtocolClient = {
  async *stream(endpoint, request, signal) {
    const response = await (endpoint.fetch ?? fetch)(`${endpoint.baseUrl}/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json", ...authHeaders(endpoint) },
      body: JSON.stringify(buildOpenAiBody(request)),
      signal,
      redirect: "error",
    });
    await failOnHttpError(response, endpoint.apiKey);
    yield* normalizeOpenAiStream(sseData(response));
  },
  async listModels(endpoint, signal) {
    const response = await (endpoint.fetch ?? fetch)(`${endpoint.baseUrl}/models`, {
      headers: authHeaders(endpoint),
      signal,
      redirect: "error",
    });
    await failOnHttpError(response, endpoint.apiKey);
    const json: any = await response.json();
    const entries: Array<any> = Array.isArray(json?.data) ? json.data : [];
    return entries.flatMap((entry) => (typeof entry?.id === "string" ? [entry.id] : []));
  },
};
