import { ChartColumnIcon, LogOutIcon, SettingsIcon } from "lucide-react";
import { useGT } from "gt-react";
import { useNavigate } from "@tanstack/react-router";

import { signOut, useAccountProfile } from "../../account/accountSession";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../ui/menu";
import { SidebarMenuButton, useSidebar } from "../ui/sidebar";

export function SidebarProfileMenu() {
  const gt = useGT();
  const navigate = useNavigate();
  const profile = useAccountProfile();
  const { isMobile, setOpenMobile } = useSidebar();
  const name = profile?.displayName ?? profile?.email ?? gt("Account");
  const initial = name.trim().charAt(0).toUpperCase() || "?";
  const open = (to: "/settings" | "/usage") => {
    if (isMobile) setOpenMobile(false);
    void navigate({ to });
  };

  return (
    <Menu>
      <MenuTrigger
        render={
          <SidebarMenuButton
            aria-label={gt("Account menu")}
            className="h-9 gap-2 data-popup-open:bg-sidebar-row-hover"
          />
        }
      >
        <span
          aria-hidden
          className="flex size-6 shrink-0 items-center justify-center rounded-full bg-sidebar-row-selected text-xs font-semibold text-sidebar-foreground"
        >
          {initial}
        </span>
        <span className="flex min-w-0 flex-col text-start leading-tight">
          <span className="truncate text-sm font-medium text-sidebar-foreground">{name}</span>
          {profile?.displayName ? (
            <span className="truncate text-2xs font-normal text-sidebar-muted-foreground">
              {profile.email}
            </span>
          ) : null}
        </span>
      </MenuTrigger>
      <MenuPopup align="start" side="top" sideOffset={6} width="content">
        <MenuItem onClick={() => open("/settings")}>
          <SettingsIcon />
          {gt("Settings")}
        </MenuItem>
        <MenuItem onClick={() => open("/usage")}>
          <ChartColumnIcon />
          {gt("Usage")}
        </MenuItem>
        <MenuSeparator />
        <MenuItem onClick={() => void signOut()}>
          <LogOutIcon />
          {gt("Log out")}
        </MenuItem>
      </MenuPopup>
    </Menu>
  );
}
