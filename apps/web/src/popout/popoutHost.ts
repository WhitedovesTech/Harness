import { isTauri } from "../env";
import { invokeTauriPopout, listenToTauriEvent } from "../tauriWindow";
import {
  effectivePopoutMode,
  popoutPath,
  POPOUT_SIZES,
  readPopoutGeometry,
  type PopoutCapabilities,
  type PopoutTarget,
} from "./popout.logic";
import { usePopoutStore } from "./popoutStore";

type OpenMode = "floating" | "window";

interface DocumentPictureInPicture {
  requestWindow(options: { width: number; height: number }): Promise<Window>;
  readonly window: Window | null;
}

const pictureInPicture = (): DocumentPictureInPicture | null =>
  (window as Window & { documentPictureInPicture?: DocumentPictureInPicture })
    .documentPictureInPicture ?? null;

/** Windows this page opened in the browser. The desktop shell keeps its own, and tells us when one closes. */
const browserWindows = new Map<string, Window>();
let watching = false;
let closedPoll: number | undefined;

export function popoutCapabilities(): PopoutCapabilities {
  return {
    desktop: isTauri(),
    pictureInPicture: pictureInPicture() !== null && pictureInPicture()?.window == null,
  };
}

function windowClosed(label: string) {
  browserWindows.delete(label);
  usePopoutStore.getState().returnLabelToSide(label);
}

/** Tab-closing is the only way back that no menu sees, so every window is watched until it goes. */
function watchWindows() {
  if (watching) return;
  watching = true;
  listenToTauriEvent("ocean://popout-closed", (label) => {
    if (typeof label === "string") windowClosed(label);
  });
  // A window opened by `window.open` has no close event the opener can hear.
  closedPoll = window.setInterval(() => {
    for (const [label, popup] of browserWindows) {
      if (popup.closed) windowClosed(label);
    }
  }, 1500);
  // Pop-outs belong to this page: leaving it takes them along.
  window.addEventListener("pagehide", () => {
    for (const popup of browserWindows.values()) popup.close();
    browserWindows.clear();
    window.clearInterval(closedPoll);
  });
}

function absoluteUrl(target: PopoutTarget): string {
  return new URL(popoutPath(target), window.location.origin).toString();
}

async function openInPictureInPicture(
  label: string,
  target: PopoutTarget,
  title: string,
): Promise<boolean> {
  const api = pictureInPicture();
  if (api === null || api.window !== null) return false;
  const geometry = readPopoutGeometry(target.kind) ?? POPOUT_SIZES.floating;
  try {
    const pip = await api.requestWindow({ width: geometry.width, height: geometry.height });
    pip.document.title = title;
    pip.document.body.style.margin = "0";
    const frame = pip.document.createElement("iframe");
    // Ocean itself on the same origin: the sandbox only has to leave its own features working.
    frame.setAttribute(
      "sandbox",
      "allow-same-origin allow-scripts allow-forms allow-popups allow-modals allow-downloads",
    );
    frame.src = absoluteUrl(target);
    frame.style.cssText = "border:0;width:100%;height:100vh;display:block";
    pip.document.body.append(frame);
    // Only a closed picture-in-picture window fires this: the document in it never navigates.
    pip.addEventListener("pagehide", () => windowClosed(label));
    browserWindows.set(label, pip);
    return true;
  } catch {
    return false;
  }
}

function openInBrowserWindow(label: string, target: PopoutTarget): boolean {
  const geometry = readPopoutGeometry(target.kind) ?? POPOUT_SIZES.window;
  const features = [
    "popup=yes",
    `width=${Math.round(geometry.width)}`,
    `height=${Math.round(geometry.height)}`,
    ...(geometry.left === undefined ? [] : [`left=${Math.round(geometry.left)}`]),
    ...(geometry.top === undefined ? [] : [`top=${Math.round(geometry.top)}`]),
  ].join(",");
  // Not noopener: the window needs this origin's storage to sign in, and `closed` needs the handle.
  const popup = window.open(absoluteUrl(target), label, features);
  if (popup === null) return false;
  browserWindows.set(label, popup);
  return true;
}

/**
 * Opens, or re-pins, the window for a tab. Returns the mode it ended in (Floating becomes a window
 * where nothing can float) or null when nothing opened, so the tab stays where it was.
 */
export async function openPopoutWindow(input: {
  readonly label: string;
  readonly target: PopoutTarget;
  readonly title: string;
  readonly mode: OpenMode;
}): Promise<OpenMode | null> {
  watchWindows();
  const capabilities = popoutCapabilities();
  const mode = effectivePopoutMode(input.mode, capabilities);
  if (capabilities.desktop) {
    const opened = invokeTauriPopout("popout_open", {
      label: input.label,
      url: absoluteUrl(input.target),
      title: input.title,
      floating: mode === "floating",
    });
    if (opened === undefined) return null;
    return opened.then(
      () => mode,
      () => null,
    );
  }
  if (mode === "floating") {
    if (await openInPictureInPicture(input.label, input.target, input.title)) return "floating";
    return openInBrowserWindow(input.label, input.target) ? "window" : null;
  }
  return openInBrowserWindow(input.label, input.target) ? "window" : null;
}

/** Switches a desktop window between Floating and Window without reloading it. */
export function pinPopoutWindow(label: string, floating: boolean): Promise<unknown> | undefined {
  return invokeTauriPopout("popout_set_always_on_top", { label, enabled: floating });
}

/** Closes the window; the page that owns the tab hears of it like any other close. */
export function closePopoutWindow(label: string): void {
  const popup = browserWindows.get(label);
  if (popup !== undefined) {
    browserWindows.delete(label);
    popup.close();
    return;
  }
  void invokeTauriPopout("popout_close", { label })?.catch(() => {});
}
