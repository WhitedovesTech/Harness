import { resolveContextLevel } from "@ocean/provider-core/contextLevel";
import { useGT } from "gt-react";
import { Button } from "../ui/button";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { composerFloatingLayerProps } from "./composerEventScope";

export function ComposerContextLevel({
  level,
  guidedTurnSeen,
  provider,
  model,
  disabled,
  onSelect,
}: {
  level: "auto" | "lean" | "guided";
  guidedTurnSeen: boolean;
  provider: string;
  model: string;
  disabled: boolean;
  onSelect: (level: "auto" | "lean" | "guided") => void;
}) {
  const gt = useGT();
  const labels = { auto: gt("Auto"), lean: gt("Lean"), guided: gt("Guided") };
  const resolved = resolveContextLevel("auto", provider, model);
  const current =
    level === "auto" ? gt("Auto ({level})", { level: labels[resolved] }) : labels[level];
  const locked = gt("Can't switch back to Lean after a Guided turn");
  const leanDescription = gt("Minimal Ocean instructions; best for strong models");
  const guidedDescription = gt("Adds a short guide to Ocean's tools; best for smaller models");
  return (
    <Menu>
      <MenuTrigger disabled={disabled} render={<Button variant="ghost-muted" size="xs" />}>
        {current}
      </MenuTrigger>
      <MenuPopup {...composerFloatingLayerProps} side="top" align="start" width="content">
        <MenuItem onClick={() => onSelect("auto")}>{labels.auto}</MenuItem>
        <SharedTooltipTrigger
          label={guidedTurnSeen ? locked : leanDescription}
          render={
            <MenuItem
              disabled={guidedTurnSeen}
              aria-description={guidedTurnSeen ? locked : leanDescription}
              onClick={() => onSelect("lean")}
            />
          }
        >
          {labels.lean}
        </SharedTooltipTrigger>
        <SharedTooltipTrigger
          label={guidedDescription}
          render={
            <MenuItem aria-description={guidedDescription} onClick={() => onSelect("guided")} />
          }
        >
          {labels.guided}
        </SharedTooltipTrigger>
      </MenuPopup>
    </Menu>
  );
}
