import * as Schema from "effect/Schema";
import {
  IsoDateTime,
  NonNegativeInt,
  PositiveInt,
  ThreadId,
  TrimmedNonEmptyString,
} from "./baseSchemas.ts";

/** What the agent says an input will do. A risky one waits for the user's approval. */
export const BeastModeIntent = Schema.Literals([
  "navigate",
  "edit",
  "delete",
  "pay",
  "send",
  "system",
  "elevate",
  "other",
]);
export type BeastModeIntent = typeof BeastModeIntent.Type;

export const BEAST_MODE_APPROVAL_INTENTS: ReadonlySet<BeastModeIntent> = new Set([
  "delete",
  "pay",
  "send",
  "system",
  "elevate",
]);

export const BeastModeButton = Schema.Literals(["left", "right", "middle"]);
export type BeastModeButton = typeof BeastModeButton.Type;

export const BeastModeTool = Schema.Literals([
  "screenshot",
  "windows",
  "focus",
  "click",
  "type",
  "keys",
  "scroll",
  "launch",
]);
export type BeastModeTool = typeof BeastModeTool.Type;

export const BeastModeApprovalStatus = Schema.Literals([
  "not_required",
  "approved",
  "denied",
  "timed_out",
]);
export type BeastModeApprovalStatus = typeof BeastModeApprovalStatus.Type;

export const BeastModeAuditResult = Schema.Literals([
  "ok",
  "error",
  "rejected",
  "denied",
  "cancelled",
]);
export type BeastModeAuditResult = typeof BeastModeAuditResult.Type;

/** Typed text is never stored: `type` records only its length. */
export const BeastModeAuditEntry = Schema.Struct({
  id: Schema.String,
  at: IsoDateTime,
  threadId: Schema.NullOr(ThreadId),
  tool: BeastModeTool,
  args: Schema.Record(Schema.String, Schema.Union([Schema.String, Schema.Number, Schema.Boolean])),
  intent: Schema.optionalKey(BeastModeIntent),
  approval: BeastModeApprovalStatus,
  result: BeastModeAuditResult,
  detail: Schema.optionalKey(Schema.String),
});
export type BeastModeAuditEntry = typeof BeastModeAuditEntry.Type;

export const BeastModeApproval = Schema.Struct({
  id: Schema.String,
  threadId: Schema.NullOr(ThreadId),
  tool: BeastModeTool,
  intent: BeastModeIntent,
  /** What the action does, with typed text left out. */
  summary: Schema.String,
  requestedAt: IsoDateTime,
});
export type BeastModeApproval = typeof BeastModeApproval.Type;

export const BeastModeState = Schema.Struct({
  enabled: Schema.Boolean,
  enabledAt: Schema.NullOr(IsoDateTime),
  allowedApps: Schema.Array(Schema.String),
  /** False where this server has no way to drive the desktop. */
  supported: Schema.Boolean,
  platform: Schema.String,
  pendingApprovals: Schema.Array(BeastModeApproval),
  /** Where every action is logged, on the machine the server runs on. */
  auditLogPath: Schema.String,
  /** The newest action this run, finished or not allowed; null until one happens. */
  lastAction: Schema.NullOr(BeastModeAuditEntry),
});
export type BeastModeState = typeof BeastModeState.Type;

export const BeastModeGetStateInput = Schema.Struct({});
export type BeastModeGetStateInput = typeof BeastModeGetStateInput.Type;

/** Enabling is an explicit act: the client sends it only after the user confirms the warning. */
export const BeastModeEnableInput = Schema.Struct({ acknowledged: Schema.Literal(true) });
export type BeastModeEnableInput = typeof BeastModeEnableInput.Type;

export const BeastModeSubscribeInput = Schema.Struct({});
export type BeastModeSubscribeInput = typeof BeastModeSubscribeInput.Type;

export const BeastModeStopInput = Schema.Struct({});
export type BeastModeStopInput = typeof BeastModeStopInput.Type;

export const BeastModeLiveFrameInput = Schema.Struct({});
export type BeastModeLiveFrameInput = typeof BeastModeLiveFrameInput.Type;

/** One look at the primary display, for a viewer watching the agent work. */
export const BeastModeLiveFrame = Schema.Struct({
  at: IsoDateTime,
  pngBase64: Schema.String,
  imageWidth: PositiveInt,
  imageHeight: PositiveInt,
});
export type BeastModeLiveFrame = typeof BeastModeLiveFrame.Type;

export const BeastModeAnswerApprovalInput = Schema.Struct({
  id: TrimmedNonEmptyString,
  decision: Schema.Literals(["approve", "deny"]),
});
export type BeastModeAnswerApprovalInput = typeof BeastModeAnswerApprovalInput.Type;

export const BeastModeAuditInput = Schema.Struct({
  limit: Schema.optional(PositiveInt),
});
export type BeastModeAuditInput = typeof BeastModeAuditInput.Type;

export const BeastModeAuditResultList = Schema.Struct({
  entries: Schema.Array(BeastModeAuditEntry),
  total: NonNegativeInt,
});
export type BeastModeAuditResultList = typeof BeastModeAuditResultList.Type;

export const BeastModeErrorReason = Schema.Literals([
  "disabled",
  "cancelled",
  "unsupported_platform",
  "approval_denied",
  "approval_timeout",
  "app_not_allowed",
  "invalid_argument",
  "not_found",
  "failed",
]);
export type BeastModeErrorReason = typeof BeastModeErrorReason.Type;

const BEAST_MODE_REASON_TEXT: Record<BeastModeErrorReason, string> = {
  disabled: "Beast Mode is off. The user turns it on in Settings.",
  cancelled: "Beast Mode was stopped before the action finished.",
  unsupported_platform: "Beast Mode cannot control this computer's desktop.",
  approval_denied: "The user declined this action.",
  approval_timeout: "The user did not answer the approval request in time.",
  app_not_allowed: "Beast Mode is limited to apps the user allowed, and this is not one.",
  invalid_argument: "The action was malformed.",
  not_found: "No matching window or app was found.",
  failed: "The action failed.",
};

export class BeastModeError extends Schema.TaggedError<BeastModeError>()("BeastModeError", {
  reason: BeastModeErrorReason,
  detail: Schema.optional(Schema.String),
}) {
  override get message(): string {
    return this.detail === undefined ? BEAST_MODE_REASON_TEXT[this.reason] : this.detail;
  }
}
