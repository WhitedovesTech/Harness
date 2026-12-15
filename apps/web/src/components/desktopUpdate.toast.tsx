import { msg } from "gt-react";

import { m } from "../i18n/messages";
import { toastManager } from "./ui/toast";

type DesktopUpdateShell = { openExternal: (url: string) => Promise<boolean> };

export async function openDesktopUpdateReleaseNotes(
  shell: DesktopUpdateShell | undefined,
  releaseUrl: string,
): Promise<void> {
  try {
    if (shell && (await shell.openExternal(releaseUrl))) return;
  } catch {}
  toastManager.add({ type: "error", title: m(msg("Unable to open release notes")) });
}
