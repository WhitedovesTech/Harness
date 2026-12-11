import { useGT } from "gt-react";
import {
  BotIcon,
  ChartColumnIcon,
  FolderIcon,
  HouseIcon,
  MessagesSquareIcon,
  SettingsIcon,
} from "lucide-react";
import { useLocation, useNavigate } from "@tanstack/react-router";
import type { ReactNode } from "react";

import { isThreadWorking } from "@ocean/client-runtime/state/thread-inbox";

import { cn } from "~/lib/utils";
import { useQuietThreadShells } from "../state/entities";
import { isAppModalPage, useNavigateToMainApp } from "./sidebar/mainAppLocation";
import { SidebarProfileMenu } from "./sidebar/SidebarProfileMenu";
import { SharedTooltipTrigger } from "./ui/shared-tooltip";
import { useSidebar } from "./ui/sidebar";

function RailItem({
  label,
  active,
  badge,
  onClick,
  children,
}: {
  label: string;
  active: boolean;
  badge?: number;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <SharedTooltipTrigger
      render={
        <button
          type="button"
          aria-label={label}
          aria-current={active ? "page" : undefined}
          onClick={onClick}
          className={cn(
            "relative grid size-10 cursor-default place-items-center rounded-lg text-sidebar-muted-foreground transition-colors duration-150 outline-hidden hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
            active && "bg-sidebar-row-selected text-sidebar-foreground",
          )}
        />
      }
      label={label}
      side="right"
    >
      {children}
      {badge !== undefined && badge > 0 ? (
        <span className="absolute -top-0.5 -right-0.5 grid min-w-4 place-items-center rounded-full bg-primary px-1 text-2xs font-semibold text-primary-foreground tabular-nums">
          {badge}
        </span>
      ) : null}
    </SharedTooltipTrigger>
  );
}

/** The 56px icon rail left of the Navigator. Desktop only; mobile keeps the sheet. */
export function AppRail() {
  const gt = useGT();
  const navigate = useNavigate();
  const navigateToMainApp = useNavigateToMainApp();
  const pathname = useLocation({ select: (location) => location.pathname });
  const { setOpen } = useSidebar();
  const threads = useQuietThreadShells();
  const runningAgents = threads.filter(
    (thread) => thread.archivedAt === null && isThreadWorking(thread),
  ).length;

  const onThreadRoute = /^\/[^/]+\/[^/]+$/.test(pathname) || pathname.startsWith("/draft/");
  const goHome = () => {
    setOpen(true);
    if (isAppModalPage(pathname)) navigateToMainApp();
    else void navigate({ to: "/" });
  };
  const goSessions = () => {
    setOpen(true);
    if (isAppModalPage(pathname)) navigateToMainApp();
  };

  return (
    <nav
      data-app-rail=""
      aria-label={gt("Primary")}
      className="relative z-20 hidden w-14 shrink-0 cursor-default flex-col items-center gap-1 border-r border-border/70 bg-(--app-chrome-background) px-2 py-2 text-sidebar-foreground select-none md:flex"
    >
      <RailItem label={gt("Home")} active={pathname === "/"} onClick={goHome}>
        <HouseIcon aria-hidden className="size-5" />
      </RailItem>
      <RailItem label={gt("Sessions")} active={onThreadRoute} onClick={goSessions}>
        <MessagesSquareIcon aria-hidden className="size-5" />
      </RailItem>
      <RailItem
        label={gt("Agents")}
        active={pathname.startsWith("/settings/providers")}
        badge={runningAgents}
        onClick={() => void navigate({ to: "/settings/providers" })}
      >
        <BotIcon aria-hidden className="size-5" />
      </RailItem>
      <RailItem
        label={gt("Projects")}
        active={pathname.startsWith("/settings/projects")}
        onClick={() => void navigate({ to: "/settings/projects" })}
      >
        <FolderIcon aria-hidden className="size-5" />
      </RailItem>
      <div className="mt-auto flex flex-col items-center gap-1">
        <RailItem
          label={gt("Usage")}
          active={pathname === "/usage"}
          onClick={() => void navigate({ to: "/usage" })}
        >
          <ChartColumnIcon aria-hidden className="size-5" />
        </RailItem>
        <RailItem
          label={gt("Settings")}
          active={pathname.startsWith("/settings")}
          onClick={() => void navigate({ to: "/settings" })}
        >
          <SettingsIcon aria-hidden className="size-5" />
        </RailItem>
        <SidebarProfileMenu rail />
      </div>
    </nav>
  );
}
