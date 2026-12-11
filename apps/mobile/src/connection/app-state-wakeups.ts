import type { Wakeups } from "@ocean/client-runtime/connection";

const MOBILE_LONG_BACKGROUND_AFTER_MS = 10_000;

export type MobileApplicationActiveWakeup = Extract<
  Wakeups.ConnectionWakeup,
  "application-active-probe" | "application-active-long"
>;

export function nextMobileBackgroundedAtMs(
  appState: string | null | undefined,
  previousBackgroundedAtMs: number | null,
  nowMs: number,
): number | null {
  if (appState === "background" || appState === "inactive") {
    return previousBackgroundedAtMs ?? nowMs;
  }
  return appState === "active" ? null : previousBackgroundedAtMs;
}

export function mobileApplicationActiveWakeup(
  backgroundedAtMs: number | null,
  activeAtMs: number,
): MobileApplicationActiveWakeup {
  return backgroundedAtMs !== null &&
    activeAtMs - backgroundedAtMs >= MOBILE_LONG_BACKGROUND_AFTER_MS
    ? "application-active-long"
    : "application-active-probe";
}
