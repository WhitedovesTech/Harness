// @effect-diagnostics nodeBuiltinImport:off - A local HTTP server stands in for the model API.
import * as NodeHttp from "node:http";
import type * as NodeNet from "node:net";

import * as HostProcess from "@ocean/shared/HostProcess";
import * as Effect from "effect/Effect";

export const testPlatform = Effect.runSync(HostProcess.Platform);

export interface Scripted {
  readonly status?: number;
  readonly body: string | ((response: NodeHttp.ServerResponse) => void);
}

export interface RecordedRequest {
  readonly method: string;
  readonly url: string;
  readonly headers: NodeHttp.IncomingHttpHeaders;
  readonly body: any;
}

export interface FakeServer {
  readonly baseUrl: string;
  readonly requests: Array<RecordedRequest>;
  readonly closed: Promise<void>;
  readonly close: () => Promise<void>;
}

export const sseBody = (frames: ReadonlyArray<unknown>): string =>
  frames
    .map((frame) => `data: ${typeof frame === "string" ? frame : JSON.stringify(frame)}\n\n`)
    .join("");

export const anthropicSseBody = (frames: ReadonlyArray<Record<string, unknown>>): string =>
  frames.map((frame) => `event: ${frame.type}\ndata: ${JSON.stringify(frame)}\n\n`).join("");

export const startFakeServer = async (script: Array<Scripted>): Promise<FakeServer> => {
  const requests: Array<RecordedRequest> = [];
  let closeSeen!: () => void;
  const closed = new Promise<void>((resolve) => (closeSeen = resolve));
  const server = NodeHttp.createServer((request, response) => {
    const chunks: Array<Buffer> = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("close", () => {
      if (!response.writableEnded) closeSeen();
    });
    request.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8");
      const recorded: RecordedRequest = {
        method: request.method ?? "GET",
        url: request.url ?? "/",
        headers: request.headers,
        body: raw === "" ? undefined : JSON.parse(raw),
      };
      requests.push(recorded);
      const next = script.shift();
      if (!next) {
        response.writeHead(500).end("script exhausted");
        return;
      }
      if (typeof next.body === "function") {
        response.writeHead(next.status ?? 200, { "content-type": "text/event-stream" });
        next.body(response);
        return;
      }
      response.writeHead(next.status ?? 200, {
        "content-type":
          next.body.startsWith("data:") || next.body.startsWith("event:")
            ? "text/event-stream"
            : "application/json",
      });
      response.end(next.body);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as NodeNet.AddressInfo;
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    requests,
    closed,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
};
