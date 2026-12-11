import { ChartColumnIcon, LogInIcon, LogOutIcon, SettingsIcon } from "lucide-react";
import { useGT } from "gt-react";
import { useNavigate } from "@tanstack/react-router";

import { signOut, useAccountProfile } from "../../account/accountSession";
import { usePrimaryEnvironment } from "../../state/environments";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../ui/menu";
import { SidebarMenuButton, useSidebar } from "../ui/sidebar";

export function SidebarProfileMenu({ rail = false }: { rail?: boolean }) {
  const gt = useGT();
  const navigate = useNavigate();
  const profile = useAccountProfile();
  const deviceName = usePrimaryEnvironment()?.label;
  const { isMobile, setOpenMobile } = useSidebar();
  const name = profile?.displayName?.trim() || profile?.email || deviceName || gt("Account");
  const initial = name.trim().charAt(0).toUpperCase() || "?";
  const open = (to: "/settings" | "/settings/account" | "/usage") => {
    if (isMobile) setOpenMobile(false);
    void navigate({ to });
  };
  const accountAction = profile ? (
    <MenuItem onClick={() => void signOut()}>
      <LogOutIcon />
      {gt("Log out")}
    </MenuItem>
  ) : (
    <MenuItem onClick={() => open("/settings/account")}>
      <LogInIcon />
      {gt("Sign in")}
    </MenuItem>
  );

  if (rail) {
    return (
      <Menu>
        <MenuTrigger
          render={
            <button
              type="button"
              aria-label={gt("Account menu")}
              className="grid size-10 cursor-default place-items-center rounded-full transition-colors duration-150 outline-hidden hover:bg-sidebar-row-hover focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
            />
          }
        >
          <span
            aria-hidden
            className="flex size-7 shrink-0 items-center justify-center rounded-full bg-sidebar-row-selected text-xs font-semibold text-sidebar-foreground"
          >
            {initial}
          </span>
        </MenuTrigger>
        <MenuPopup align="start" side="right" sideOffset={6} width="content">
          <MenuItem onClick={() => open("/settings")}>
            <SettingsIcon />
            {gt("Settings")}
          </MenuItem>
          <MenuItem onClick={() => open("/usage")}>
            <ChartColumnIcon />
            {gt("Usage")}
          </MenuItem>
          <MenuSeparator />
          {accountAction}
        </MenuPopup>
      </Menu>
    );
  }

  return (
    <Menu>
      <MenuTrigger render={<SidebarMenuButton aria-label={gt("Account menu")} size="lg" />}>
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
        {accountAction}
      </MenuPopup>
    </Menu>
  );
}
