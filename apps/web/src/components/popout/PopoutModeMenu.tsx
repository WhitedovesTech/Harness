import type { ScopedThreadRef } from "@ocean/contracts";
import { msg, useGT, useMessages } from "gt-react";
import { PictureInPicture2 } from "lucide-react";

import { Button } from "~/components/ui/button";
import { Menu, MenuPopup, MenuRadioGroup, MenuRadioItem, MenuTrigger } from "~/components/ui/menu";
import { toastManager } from "~/components/ui/toast";
import { popoutKey, popoutKindOf, type PopoutMode } from "~/popout/popout.logic";
import { setSurfacePopoutMode } from "~/popout/popoutActions";
import { selectPopoutMode, usePopoutStore } from "~/popout/popoutStore";
import type { RightPanelSurface } from "~/rightPanelStore";

const MODE_LABELS = {
  floating: msg("Floating", { $context: "pop-out window mode" }),
  side: msg("Side", { $context: "pop-out window mode" }),
  window: msg("Window", { $context: "pop-out window mode" }),
} as const satisfies Record<PopoutMode, unknown>;

const MODE_ORDER = ["floating", "side", "window"] as const satisfies ReadonlyArray<PopoutMode>;

/**
 * One button on a tab's header that picks where the tab shows. Side is the right panel, Floating a
 * small window above other apps, Window an ordinary one. Tabs that need the whole chat around them
 * have no button.
 */
export function PopoutModeMenu(props: {
  readonly threadRef: ScopedThreadRef;
  readonly surface: RightPanelSurface;
  /** The window's title: the tab's own. */
  readonly title: string;
}) {
  const { threadRef, surface, title } = props;
  const gt = useGT();
  const messages = useMessages();
  const mode = usePopoutStore(selectPopoutMode(popoutKey(threadRef, surface.id)));
  if (popoutKindOf(surface) === null) return null;

  const choose = async (next: PopoutMode) => {
    const result = await setSurfacePopoutMode({ threadRef, surface, mode: next, title });
    if (next !== "side" && result === "side") {
      toastManager.add({
        type: "warning",
        title: gt("Could not open the window"),
        description: gt("The tab stays in the panel. Check that this app may open pop-up windows."),
      });
    }
  };

  return (
    <Menu>
      <MenuTrigger
        render={
          <Button
            aria-label={gt("Show this tab in a window")}
            size="icon-xs"
            variant={mode === "side" ? "ghost" : "secondary"}
          />
        }
      >
        <PictureInPicture2 aria-hidden className="size-3.5" />
      </MenuTrigger>
      <MenuPopup align="end" side="bottom" sideOffset={6}>
        <MenuRadioGroup value={mode} onValueChange={(value) => void choose(value as PopoutMode)}>
          {MODE_ORDER.map((option) => (
            <MenuRadioItem key={option} value={option} closeOnClick>
              {messages(MODE_LABELS[option])}
            </MenuRadioItem>
          ))}
        </MenuRadioGroup>
      </MenuPopup>
    </Menu>
  );
}
