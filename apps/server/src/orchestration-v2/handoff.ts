import { type HandoffBrief, HandoffReport } from "@ocean/contracts";
import * as Schema from "effect/Schema";

export function formatHandoffBrief(goal: string, brief: HandoffBrief): string {
  return `Handoff brief\n${JSON.stringify({ goal, ...brief }, null, 2)}`;
}

const decodeReport = Schema.decodeUnknownOption(Schema.fromJsonString(HandoffReport));

export function readHandoffReport(text: string | null): HandoffReport | undefined {
  if (text === null) return undefined;
  const fenced = /(?:^|\r?\n)```handoff\r?\n([\s\S]*?)\r?\n```(?:\r?\n|$)/.exec(text);
  if (fenced?.[1] === undefined) return undefined;
  const report = decodeReport(fenced[1]);
  return report._tag === "Some" ? report.value : undefined;
}
