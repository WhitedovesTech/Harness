import type { CSSProperties } from "react";
import { ThinkingOrb } from "thinking-orbs";
import { useTheme } from "~/hooks/useTheme";
import type { TimelineWorkEntry } from "./timelineRowContext";

/**
 * Permitted thinking-orbs states for Ocean.
 * Note: "shaping" is intentionally excluded per user preference.
 */
export type OceanOrbState =
  | "working"
  | "searching"
  | "solving"
  | "listening"
  | "connecting"
  | "weaving"
  | "composing"
  | "breathing";

const CAN_USE_CANVAS_2D = (() => {
  if (typeof document === "undefined" || typeof navigator === "undefined") return false;
  if (navigator.userAgent.toLowerCase().includes("jsdom")) return false;
  try {
    const canvas = document.createElement("canvas");
    return typeof canvas.getContext === "function" && canvas.getContext("2d") !== null;
  } catch {
    return false;
  }
})();

export function resolveWorkEntryOrbState(entry: TimelineWorkEntry): OceanOrbState {
  const tone = entry.tone;
  const label = (entry.label ?? "").toLowerCase();
  const detail = (entry.detail ?? "").toLowerCase();
  const combined = `${label} ${detail}`;

  if (tone === "thinking" || entry.itemType === "reasoning") {
    return "breathing";
  }
  if (
    combined.includes("search") ||
    combined.includes("grep") ||
    combined.includes("find") ||
    combined.includes("glob") ||
    combined.includes("web") ||
    combined.includes("lookup") ||
    combined.includes("read")
  ) {
    return "searching";
  }
  if (
    combined.includes("command") ||
    combined.includes("bash") ||
    combined.includes("shell") ||
    combined.includes("terminal") ||
    combined.includes("test") ||
    combined.includes("edit") ||
    combined.includes("write") ||
    combined.includes("patch")
  ) {
    return "solving";
  }
  if (
    combined.includes("plan") ||
    combined.includes("subagent") ||
    combined.includes("workflow") ||
    combined.includes("task") ||
    combined.includes("compact")
  ) {
    return "weaving";
  }
  if (
    combined.includes("mcp") ||
    combined.includes("connect") ||
    combined.includes("auth") ||
    combined.includes("fetch")
  ) {
    return "connecting";
  }
  if (combined.includes("listen") || combined.includes("voice") || combined.includes("audio")) {
    return "listening";
  }
  if (combined.includes("compos") || combined.includes("draft") || combined.includes("generat")) {
    return "composing";
  }
  return "working";
}

export function OceanAgentOrb({
  state = "working",
  size = 20,
  paused = false,
  className,
  style,
}: {
  readonly state?: OceanOrbState;
  readonly size?: 20 | 64;
  readonly paused?: boolean;
  readonly className?: string;
  readonly style?: CSSProperties;
}) {
  const { resolvedTheme } = useTheme();

  if (!CAN_USE_CANVAS_2D) {
    return (
      <span
        data-ocean-orb={state}
        aria-hidden="true"
        className={className ?? "inline-block size-3.5 shrink-0 rounded-full bg-current/35"}
        style={style}
      />
    );
  }

  return (
    <ThinkingOrb
      state={state}
      size={size}
      theme={resolvedTheme}
      paused={paused}
      aria-hidden="true"
      {...(className ? { className } : {})}
      {...(style ? { style } : {})}
    />
  );
}
