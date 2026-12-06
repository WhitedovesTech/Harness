import * as Schema from "effect/Schema";

import { TrimmedNonEmptyString } from "./baseSchemas.ts";

const BriefItem = TrimmedNonEmptyString.check(Schema.isMaxLength(500));
const BriefList = Schema.Array(BriefItem).check(Schema.isMaxLength(30));

const HandoffWorkspace = Schema.Struct({
  branch: Schema.NullOr(BriefItem),
  commit: Schema.NullOr(BriefItem),
});

export const HandoffBrief = Schema.Struct({
  paths: BriefList,
  constraints: BriefList,
  doneCriteria: BriefList,
  parent: HandoffWorkspace,
});
export type HandoffBrief = typeof HandoffBrief.Type;

export const HandoffReport = Schema.Struct({
  status: Schema.Literals(["completed", "partial", "blocked", "failed"]),
  summary: TrimmedNonEmptyString.check(Schema.isMaxLength(2_000)),
  workspace: HandoffWorkspace,
  filesChanged: BriefList,
  testsRun: BriefList,
  openIssues: BriefList,
});
export type HandoffReport = typeof HandoffReport.Type;

export const ThreadHandoffDetails = Schema.Union([
  Schema.Struct({
    goal: TrimmedNonEmptyString.check(Schema.isMaxLength(2_000)),
    brief: HandoffBrief,
  }),
  Schema.Struct({ report: HandoffReport }),
]);
