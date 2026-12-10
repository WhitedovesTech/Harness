import type {
  BeastModeAuditEntry,
  BeastModeAuditResult,
  BeastModeIntent,
  BeastModeTool,
} from "@ocean/contracts";
import { msg } from "gt-react";

import { m, type MessageResolver } from "../../i18n/messages";

/** The desktop shell registers this while Beast Mode is on. Key names stay English. */
export const BEAST_MODE_KILL_HOTKEY = "Ctrl+Alt+Shift+Esc";

const INTENT_LABELS: Record<BeastModeIntent, string> = {
  navigate: msg("Navigate"),
  edit: msg("Edit"),
  delete: msg("Delete"),
  pay: msg("Pay"),
  send: msg("Send"),
  system: msg("Change system settings"),
  elevate: msg("Run as administrator"),
  other: msg("Something else"),
};

const RESULT_LABELS: Record<BeastModeAuditResult, string> = {
  ok: msg("Done"),
  error: msg("Failed"),
  rejected: msg("Blocked"),
  denied: msg("Declined"),
  cancelled: msg("Stopped"),
};

export const intentLabel = (intent: BeastModeIntent, resolve: MessageResolver = m) =>
  resolve(INTENT_LABELS[intent]);

export const resultLabel = (result: BeastModeAuditResult, resolve: MessageResolver = m) =>
  resolve(RESULT_LABELS[result]);

export const resultBadgeVariant = (result: BeastModeAuditResult) =>
  result === "ok" ? "success" : result === "error" ? "error" : "warning";

const text = (value: unknown) =>
  typeof value === "string" || typeof value === "number" ? value : "";

/** A sentence for one logged action. Typed text is never stored, so only its length reaches here. */
export function describeAuditEntry(
  entry: Pick<BeastModeAuditEntry, "tool" | "args">,
  resolve: MessageResolver = m,
): string {
  const { args } = entry;
  const tool: BeastModeTool = entry.tool;
  switch (tool) {
    case "screenshot":
      return resolve(msg("Took a screenshot"));
    case "windows":
      return resolve(msg("Listed open windows"));
    case "focus":
      return resolve(msg("Focused {target}", { target: text(args.target) }));
    case "click":
      return resolve(msg("Clicked at {x}, {y}", { x: text(args.x), y: text(args.y) }));
    case "type":
      return resolve(
        msg("{count, plural, one {Typed {count} character} other {Typed {count} characters}}", {
          count: typeof args.length === "number" ? args.length : 0,
        }),
      );
    case "keys":
      return resolve(msg("Pressed {keys}", { keys: text(args.keys) }));
    case "scroll":
      return resolve(msg("Scrolled"));
    case "launch":
      return resolve(msg("Launched {app}", { app: text(args.app) }));
  }
}
