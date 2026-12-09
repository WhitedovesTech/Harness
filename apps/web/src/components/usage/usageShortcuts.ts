import { msg } from "gt-react";
import type { KeybindingCommand, ResolvedKeybindingsConfig } from "@ocean/contracts";
import type { UsageChartMetric } from "./UsageProviderChart";
import { resolveShortcutCommand, type ShortcutEventLike } from "../../keybindings";

export type UsageMetric = UsageChartMetric | "limits" | "system";
export const METRIC_OPTIONS = [
  { value: "limits", label: msg("Plans"), command: "usage.limits" },
  { value: "cost", label: msg("Spend"), command: "usage.cost" },
  { value: "tokens", label: msg("Tokens"), command: "usage.tokens" },
] as const satisfies readonly { value: UsageMetric; label: string; command: KeybindingCommand }[];

/** The page tabs: every metric plus the live System view, which has no keyboard shortcut. */
export const USAGE_TABS = [
  ...METRIC_OPTIONS,
  { value: "system", label: msg("Machine"), command: undefined },
] as const;

export const WINDOW_OPTIONS = [
  { days: 1, label: msg("Past 24h"), command: "usage.period.day" },
  { days: 7, label: msg("7 days"), command: "usage.period.week" },
  { days: 30, label: msg("30 days"), command: "usage.period.month" },
  { days: 90, label: msg("90 days"), command: "usage.period.quarter" },
] as const;

export function resolveUsageShortcut(
  event: ShortcutEventLike & { target: EventTarget | null },
  keybindings: ResolvedKeybindingsConfig,
) {
  const target = event.target;
  if (
    target instanceof HTMLElement &&
    (target.tagName === "INPUT" ||
      target.tagName === "TEXTAREA" ||
      target.tagName === "SELECT" ||
      target.isContentEditable ||
      target.closest(
        '[role="dialog"]:not([data-app-modal]), [aria-modal="true"]:not([data-app-modal]), [data-slot$="popup"]:not([data-app-modal])',
      ))
  ) {
    return null;
  }

  return resolveShortcutCommand(event, keybindings, {
    context: { usagePageOpen: true },
  });
}
