import { describe, expect, it } from "@effect/vitest";
// @effect-diagnostics nodeBuiltinImport:off - A local HTTP server stands in for the model API.
import * as NodeHttp from "node:http";
import { anthropicClient } from "./anthropic.ts";
import { openAiClient } from "./openai.ts";

describe("provider redirects", () => {
  it("does not send credentials to a redirect destination", async () => {
    let received = false;
    const destination = NodeHttp.createServer((_request, response) => {
      received = true;
      response.end("{}");
    });
    await new Promise<void>((resolve) => destination.listen(0, "127.0.0.1", resolve));
    const port = (destination.address() as { port: number }).port;
    const source = NodeHttp.createServer((_request, response) => {
      response.writeHead(302, { location: `http://127.0.0.1:${port}/` });
      response.end();
    });
    await new Promise<void>((resolve) => source.listen(0, "127.0.0.1", resolve));
    try {
      const sourcePort = (source.address() as { port: number }).port;
      const endpoint = { baseUrl: `http://127.0.0.1:${sourcePort}`, apiKey: "secret" };
      for (const client of [anthropicClient, openAiClient]) {
        await expect(client.listModels(endpoint, new AbortController().signal)).rejects.toThrow();
      }
      expect(received).toBe(false);
    } finally {
      source.close();
      destination.close();
    }
  });
});
