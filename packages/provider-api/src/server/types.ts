import * as Schema from "effect/Schema";

/** The neutral conversation both wire protocols are built from and parsed into. */

export interface ToolCall {
  readonly id: string;
  readonly name: string;
  /** Raw JSON text exactly as the model produced it. */
  readonly arguments: string;
}

export type Message =
  | { readonly role: "user"; readonly text: string }
  | {
      readonly role: "assistant";
      readonly text: string;
      readonly toolCalls: ReadonlyArray<ToolCall>;
    }
  | {
      readonly role: "tool";
      readonly toolCallId: string;
      readonly name: string;
      readonly content: string;
      readonly isError: boolean;
    };

export interface ToolSpec {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: Record<string, unknown>;
}

export interface ChatRequest {
  readonly model: string;
  readonly system: string;
  readonly messages: ReadonlyArray<Message>;
  readonly tools: ReadonlyArray<ToolSpec>;
  readonly maxOutputTokens?: number | undefined;
}

export type StopReason = "stop" | "tool_calls" | "length" | "other";

export type StreamEvent =
  | { readonly type: "text"; readonly delta: string }
  | { readonly type: "reasoning"; readonly delta: string }
  | { readonly type: "tool_call"; readonly call: ToolCall }
  | {
      readonly type: "usage";
      readonly inputTokens?: number | undefined;
      readonly outputTokens?: number | undefined;
    }
  | { readonly type: "done"; readonly stopReason: StopReason };

export interface Endpoint {
  readonly baseUrl: string;
  readonly apiKey: string;
  readonly fetch?: typeof globalThis.fetch;
}

export interface ProtocolClient {
  readonly stream: (
    endpoint: Endpoint,
    request: ChatRequest,
    signal: AbortSignal,
  ) => AsyncGenerator<StreamEvent, void, undefined>;
  readonly listModels: (endpoint: Endpoint, signal: AbortSignal) => Promise<ReadonlyArray<string>>;
}

/** A non-2xx answer. The body is trimmed and never contains the key. */
export class ApiHttpError extends Schema.TaggedError<ApiHttpError>()("ApiHttpError", {
  status: Schema.Number,
  body: Schema.String,
}) {
  override get message(): string {
    return `HTTP ${this.status}${this.body ? `: ${this.body}` : ""}`;
  }
}

export const redactSecret = (text: string, secret: string): string =>
  secret.length < 4 ? text : text.split(secret).join("[redacted]");

export class ApiCatalogError extends Schema.TaggedError<ApiCatalogError>()("ApiCatalogError", {
  message: Schema.String,
}) {}

export class ApiIoError extends Schema.TaggedError<ApiIoError>()("ApiIoError", {
  message: Schema.String,
}) {}

export const ioError = (cause: unknown): ApiIoError =>
  new ApiIoError({ message: cause instanceof Error ? cause.message : "An I/O operation failed." });
