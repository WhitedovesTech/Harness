import type { History } from "./history.ts";
import type { ChatRequest, Message, ProtocolClient, Endpoint, ToolSpec } from "./types.ts";

export const COMPACTION_THRESHOLD = 0.8;
/** The newest messages kept verbatim, as a share of the context window. */
const KEEP_RECENT_SHARE = 0.25;
const TRANSCRIPT_ITEM_LIMIT = 2_000;

export const SUMMARY_MARKER = "[Summary of the earlier conversation]";

export const SUMMARY_SYSTEM =
  "You compress a coding-agent conversation. Write a dense summary that lets the agent continue the work: the user's goals and constraints, decisions made, files read or changed (with paths), commands run and their important results, errors hit, and what remains to do. Keep exact identifiers, paths and commands. No preamble.";

export const estimateTokens = (text: string): number => Math.ceil(text.length / 4);

export const estimateMessageTokens = (message: Message): number => {
  switch (message.role) {
    case "user":
      return estimateTokens(message.text) + 4;
    case "assistant":
      return (
        estimateTokens(message.text) +
        message.toolCalls.reduce(
          (total, call) => total + estimateTokens(call.name + call.arguments) + 8,
          4,
        )
      );
    case "tool":
      return estimateTokens(message.content) + 8;
  }
};

export const estimateRequestTokens = (
  system: string,
  tools: ReadonlyArray<ToolSpec>,
  history: History,
): number => {
  const fixed = estimateTokens(system) + estimateTokens(JSON.stringify(tools));
  const reported = history.lastPromptTokens;
  const counted = history.lastPromptMessageCount;
  if (reported !== undefined && counted !== undefined && counted <= history.messages.length) {
    return (
      reported +
      history.messages.slice(counted).reduce((total, m) => total + estimateMessageTokens(m), 0)
    );
  }
  return fixed + history.messages.reduce((total, m) => total + estimateMessageTokens(m), 0);
};

export const shouldCompact = (
  system: string,
  tools: ReadonlyArray<ToolSpec>,
  history: History,
  contextWindow: number,
): boolean => estimateRequestTokens(system, tools, history) > contextWindow * COMPACTION_THRESHOLD;

/** The index of the first message kept verbatim, or undefined when there is nothing to fold. */
export const planCompaction = (
  messages: ReadonlyArray<Message>,
  contextWindow: number,
): number | undefined => {
  const budget = contextWindow * KEEP_RECENT_SHARE;
  let used = 0;
  let cut = messages.length - 1;
  for (let index = messages.length - 1; index >= 1; index--) {
    used += estimateMessageTokens(messages[index]!);
    if (used > budget) break;
    cut = index;
  }
  // A tool result must stay with the assistant message that asked for it.
  while (cut > 0 && messages[cut]?.role === "tool") cut--;
  return cut >= 1 ? cut : undefined;
};

const clip = (text: string) =>
  text.length > TRANSCRIPT_ITEM_LIMIT
    ? `${text.slice(0, TRANSCRIPT_ITEM_LIMIT)}… [${text.length - TRANSCRIPT_ITEM_LIMIT} more characters]`
    : text;

export const renderTranscript = (messages: ReadonlyArray<Message>): string =>
  messages
    .map((message) => {
      switch (message.role) {
        case "user":
          return `[user]\n${clip(message.text)}`;
        case "assistant":
          return [
            `[assistant]\n${clip(message.text)}`,
            ...message.toolCalls.map((call) => `[tool call ${call.name}] ${clip(call.arguments)}`),
          ].join("\n");
        case "tool":
          return `[tool result ${message.name}${message.isError ? " (error)" : ""}]\n${clip(message.content)}`;
      }
    })
    .join("\n\n");

export const applyCompaction = (
  messages: ReadonlyArray<Message>,
  cut: number,
  summary: string,
): Array<Message> => [
  { role: "user", text: `${SUMMARY_MARKER}\n${summary.trim()}` },
  ...messages.slice(cut),
];

/** Summarizes `messages` with the conversation's own model; no tools are offered. */
export const summarizeMessages = async (input: {
  readonly client: ProtocolClient;
  readonly endpoint: Endpoint;
  readonly model: string;
  readonly messages: ReadonlyArray<Message>;
  readonly contextWindow: number;
  readonly maxOutputTokens?: number | undefined;
  readonly signal: AbortSignal;
}): Promise<string> => {
  // Leave room in the window for the summary request itself.
  const maxChars = Math.floor(input.contextWindow * 0.6 * 4);
  let transcript = renderTranscript(input.messages);
  if (transcript.length > maxChars) {
    const half = Math.floor(maxChars / 2);
    transcript = `${transcript.slice(0, half)}\n… [middle omitted] …\n${transcript.slice(-half)}`;
  }
  const request: ChatRequest = {
    model: input.model,
    system: SUMMARY_SYSTEM,
    messages: [{ role: "user", text: `Summarize this conversation:\n\n${transcript}` }],
    tools: [],
    maxOutputTokens: input.maxOutputTokens,
  };
  let text = "";
  for await (const event of input.client.stream(input.endpoint, request, input.signal)) {
    if (event.type === "text") text += event.delta;
  }
  if (text.trim() === "") throw new Error("The model returned an empty summary.");
  return text;
};
