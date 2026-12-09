import { useGT } from "gt-react";
import { CopyIcon, MinusIcon, SquareIcon, XIcon } from "lucide-react";

import { hasTauriFrame, invokeTauriWindow } from "../tauriWindow";

const captionButton =
  "grid h-full w-[46px] cursor-default place-items-center outline-none transition-colors duration-75 hover:bg-foreground/10 active:bg-foreground/15 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring";

export function TauriCaption() {
  const gt = useGT();
  if (!hasTauriFrame()) return null;

  return (
    <div
      className="fixed top-0 right-0 z-[90] flex h-9 text-foreground"
      role="group"
      aria-label={gt("Window controls")}
    >
      <button
        type="button"
        data-tauri-caption-button
        aria-label={gt("Minimize window")}
        className={captionButton}
        onClick={() => void invokeTauriWindow("minimize")}
      >
        <MinusIcon aria-hidden className="size-3" />
      </button>
      <button
        type="button"
        data-tauri-caption-button
        aria-label={gt("Maximize or restore window")}
        className={captionButton}
        onClick={() => void invokeTauriWindow("toggle_maximize")}
      >
        <SquareIcon aria-hidden className="size-[11px] [[data-tauri-maximized]_&]:hidden" />
        <CopyIcon aria-hidden className="hidden size-3 [[data-tauri-maximized]_&]:block" />
      </button>
      <button
        type="button"
        data-tauri-caption-button
        aria-label={gt("Close window")}
        className={`${captionButton} hover:bg-destructive hover:text-destructive-foreground active:bg-destructive/85`}
        onClick={() => void invokeTauriWindow("close")}
      >
        <XIcon aria-hidden className="size-3.5" />
      </button>
    </div>
  );
}
