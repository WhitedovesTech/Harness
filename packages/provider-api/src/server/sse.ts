export interface SseMessage {
  readonly event: string | undefined;
  readonly data: string;
}

/** Parses a server-sent-events body into messages. Comments and id/retry fields are dropped. */
export async function* parseSse(
  body: AsyncIterable<Uint8Array | string>,
): AsyncGenerator<SseMessage, void, undefined> {
  const decoder = new TextDecoder();
  let buffer = "";
  let event: string | undefined;
  let data: Array<string> = [];

  const flush = (): SseMessage | undefined => {
    const message = data.length > 0 ? { event, data: data.join("\n") } : undefined;
    event = undefined;
    data = [];
    return message;
  };

  const handleLine = (line: string): SseMessage | undefined => {
    if (line === "") return flush();
    if (line.startsWith(":")) return undefined;
    const colon = line.indexOf(":");
    const field = colon === -1 ? line : line.slice(0, colon);
    let value = colon === -1 ? "" : line.slice(colon + 1);
    if (value.startsWith(" ")) value = value.slice(1);
    if (field === "event") event = value;
    else if (field === "data") data.push(value);
    return undefined;
  };

  for await (const chunk of body) {
    buffer += typeof chunk === "string" ? chunk : decoder.decode(chunk, { stream: true });
    let newline: number;
    while ((newline = buffer.search(/\r\n|\n|\r/)) !== -1) {
      // A lone \r at the end may be the first half of \r\n.
      if (buffer[newline] === "\r" && newline === buffer.length - 1) break;
      const line = buffer.slice(0, newline);
      buffer = buffer.slice(newline + (buffer.startsWith("\r\n", newline) ? 2 : 1));
      const message = handleLine(line);
      if (message) yield message;
    }
  }
  buffer += decoder.decode();
  if (buffer !== "") {
    const message = handleLine(buffer.replace(/\r$/, ""));
    if (message) yield message;
  }
  const last = flush();
  if (last) yield last;
}
