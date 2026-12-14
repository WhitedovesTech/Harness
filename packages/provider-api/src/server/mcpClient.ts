import { parseSse } from "./sse.ts";
import { capOutput, type ToolDefinition } from "./tools.ts";

const PROTOCOL_VERSION = "2025-03-26";

export interface McpEndpoint {
  readonly endpoint: string;
  readonly authorizationHeader: string;
  /** Ask the server to list a core set plus `tool_search`, since small context windows pay per tool. */
  readonly deferTools?: boolean;
  readonly fetch?: typeof globalThis.fetch;
}

/** Minimal streamable-HTTP MCP client: initialize, tools/list and tools/call. */
export class McpClient {
  readonly #endpoint: McpEndpoint;
  #sessionId: string | undefined;
  #nextId = 1;
  #initialized: Promise<void> | undefined;

  constructor(endpoint: McpEndpoint) {
    this.#endpoint = endpoint;
  }

  #headers(): Record<string, string> {
    return {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      authorization: this.#endpoint.authorizationHeader,
      "mcp-protocol-version": PROTOCOL_VERSION,
      ...(this.#sessionId ? { "mcp-session-id": this.#sessionId } : {}),
      ...(this.#endpoint.deferTools ? { "ocean-tool-exposure": "deferred" } : {}),
    };
  }

  async #post(body: Record<string, unknown>, signal: AbortSignal): Promise<any> {
    const response = await (this.#endpoint.fetch ?? fetch)(this.#endpoint.endpoint, {
      method: "POST",
      headers: this.#headers(),
      body: JSON.stringify(body),
      signal,
    });
    const session = response.headers.get("mcp-session-id");
    if (session) this.#sessionId = session;
    if (!response.ok) throw new Error(`MCP request failed with HTTP ${response.status}`);
    if (!("id" in body)) {
      await response.body?.cancel().catch(() => undefined);
      return undefined;
    }
    const contentType = response.headers.get("content-type") ?? "";
    let result: any;
    if (contentType.includes("text/event-stream") && response.body) {
      for await (const message of parseSse(response.body as AsyncIterable<Uint8Array>)) {
        try {
          const json = JSON.parse(message.data);
          if (json.id === body.id) {
            result = json;
            break;
          }
        } catch {
          // Ignore non-JSON events.
        }
      }
    } else {
      result = await response.json();
    }
    if (result?.error) throw new Error(result.error.message ?? "MCP error");
    return result?.result;
  }

  #ensureInitialized(signal: AbortSignal): Promise<void> {
    this.#initialized ??= (async () => {
      await this.#post(
        {
          jsonrpc: "2.0",
          id: this.#nextId++,
          method: "initialize",
          params: {
            protocolVersion: PROTOCOL_VERSION,
            capabilities: {},
            clientInfo: { name: "ocean-api-provider", version: "1.0.0" },
          },
        },
        signal,
      );
      await this.#post({ jsonrpc: "2.0", method: "notifications/initialized" }, signal);
    })().catch((error) => {
      this.#initialized = undefined;
      throw error;
    });
    return this.#initialized;
  }

  async listTools(signal: AbortSignal): Promise<ReadonlyArray<ToolDefinition>> {
    await this.#ensureInitialized(signal);
    const result = await this.#post(
      { jsonrpc: "2.0", id: this.#nextId++, method: "tools/list", params: {} },
      signal,
    );
    const tools: Array<any> = Array.isArray(result?.tools) ? result.tools : [];
    return tools.flatMap((tool): Array<ToolDefinition> => {
      if (typeof tool?.name !== "string") return [];
      const name: string = tool.name;
      return [
        {
          kind: "mcp",
          spec: {
            name,
            description: typeof tool.description === "string" ? tool.description : "",
            inputSchema:
              tool.inputSchema && typeof tool.inputSchema === "object"
                ? tool.inputSchema
                : { type: "object", properties: {} },
          },
          run: async (args, context) => {
            try {
              const call = await this.callTool(name, args, context.signal);
              return call;
            } catch (error) {
              if (context.signal.aborted) throw error;
              return { content: `MCP tool failed: ${(error as Error).message}`, isError: true };
            }
          },
        },
      ];
    });
  }

  async callTool(
    name: string,
    args: Record<string, unknown>,
    signal: AbortSignal,
  ): Promise<{ content: string; isError: boolean }> {
    await this.#ensureInitialized(signal);
    const result = await this.#post(
      {
        jsonrpc: "2.0",
        id: this.#nextId++,
        method: "tools/call",
        params: { name, arguments: args },
      },
      signal,
    );
    const parts: Array<any> = Array.isArray(result?.content) ? result.content : [];
    const text = parts
      .map((part) => (part?.type === "text" ? part.text : `[${part?.type ?? "content"}]`))
      .join("\n");
    const content =
      text !== ""
        ? text
        : result?.structuredContent
          ? JSON.stringify(result.structuredContent)
          : "";
    return { content: capOutput(content), isError: result?.isError === true };
  }
}
