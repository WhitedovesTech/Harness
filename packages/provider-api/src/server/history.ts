// @effect-diagnostics nodeBuiltinImport:off - History is a small JSON file per conversation.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import type { Message } from "./types.ts";

export interface History {
  readonly version: 1;
  messages: Array<Message>;
  /** Prompt size the endpoint last reported, and how many messages that prompt held. */
  lastPromptTokens?: number | undefined;
  lastPromptMessageCount?: number | undefined;
}

export const emptyHistory = (): History => ({ version: 1, messages: [] });

export const INTERRUPTED_TOOL_RESULT = "The user stopped this run before the tool finished.";

/** Gives every tool call an answer so an interrupted or crashed turn never breaks the next request. */
export const repairMessages = (messages: ReadonlyArray<Message>): Array<Message> => {
  const out: Array<Message> = [];
  for (let index = 0; index < messages.length; index++) {
    const message = messages[index]!;
    out.push(message);
    if (message.role !== "assistant" || message.toolCalls.length === 0) continue;
    const answered = new Set<string>();
    let next = index + 1;
    while (messages[next]?.role === "tool") {
      const tool = messages[next]!;
      if (tool.role === "tool") answered.add(tool.toolCallId);
      out.push(tool);
      next++;
    }
    for (const call of message.toolCalls) {
      if (!answered.has(call.id))
        out.push({
          role: "tool",
          toolCallId: call.id,
          name: call.name,
          content: INTERRUPTED_TOOL_RESULT,
          isError: true,
        });
    }
    index = next - 1;
  }
  return out;
};

export class HistoryStore {
  readonly #directory: string;

  constructor(directory: string) {
    this.#directory = directory;
  }

  #file(id: string) {
    return NodePath.join(this.#directory, `${id.replace(/[^a-zA-Z0-9_-]/g, "_")}.json`);
  }

  async load(id: string): Promise<History> {
    try {
      const parsed = JSON.parse(await NodeFSP.readFile(this.#file(id), "utf8")) as History;
      if (parsed.version !== 1 || !Array.isArray(parsed.messages)) return emptyHistory();
      return { ...parsed, messages: repairMessages(parsed.messages) };
    } catch {
      return emptyHistory();
    }
  }

  async save(id: string, history: History): Promise<void> {
    const file = this.#file(id);
    await NodeFSP.mkdir(this.#directory, { recursive: true });
    const temporary = `${file}.${process.pid}.tmp`;
    await NodeFSP.writeFile(temporary, JSON.stringify(history), "utf8");
    await NodeFSP.rename(temporary, file);
  }
}
