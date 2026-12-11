import { workspaceAreaProps } from "../lib/workspaceFocus";
import { T, useGT } from "gt-react";
import { FolderPlusIcon, FolderOpenIcon, MessageSquarePlusIcon } from "lucide-react";

import { openCommandPalette } from "../commandPaletteBus";
import { isElectron } from "../env";
import { useScratchProject } from "../hooks/useScratchProject";
import { usePrimaryEnvironmentId } from "../state/environments";
import { HomeGreeting } from "./HomeGreeting";
import { Button } from "./ui/button";
import { Empty, EmptyDescription, EmptyHeader } from "./ui/empty";
import { SidebarInset } from "./ui/sidebar";
import { WorkspacePageHeader } from "./WorkspacePageHeader";

export function NoProjectsHero() {
  const gt = useGT();
  const contentArea = workspaceAreaProps("home", 1, gt("Home"));
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const { scratchEnvironmentId, startScratchThread } = useScratchProject();
  const scratchTargetEnvironmentId = scratchEnvironmentId(primaryEnvironmentId);

  return (
    <SidebarInset
      {...contentArea}
      role="main"
      className="h-dvh min-h-0 overflow-hidden overscroll-y-none"
    >
      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-x-hidden bg-background bg-radial from-primary/8 via-transparent to-transparent">
        {/* The desktop window only moves where CSS opts in, so keep a titlebar strip. */}
        {isElectron ? <WorkspacePageHeader electron /> : null}
        <Empty size="hero" className="flex-1">
          <div className="w-full max-w-lg px-6 py-12">
            <EmptyHeader className="max-w-none">
              <div
                aria-hidden
                className="mb-4 flex size-14 items-center justify-center rounded-2xl border border-primary/20 bg-primary/8 text-primary shadow-sm"
              >
                <FolderOpenIcon className="size-6" />
              </div>
              <p className="text-center font-semibold text-3xl text-foreground tracking-tight">
                <HomeGreeting />
              </p>
              <EmptyDescription>
                {scratchTargetEnvironmentId === null
                  ? gt("Add a project to start your first session.")
                  : gt("Add a project, or start without one.")}
              </EmptyDescription>
              <div className="mt-6 flex justify-center gap-2">
                <Button size="sm" onClick={() => openCommandPalette({ open: "add-project" })}>
                  <FolderPlusIcon />
                  <T>Add project</T>
                </Button>
                {scratchTargetEnvironmentId === null ? null : (
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => void startScratchThread(scratchTargetEnvironmentId)}
                  >
                    <MessageSquarePlusIcon />
                    <T>Start a session without a project</T>
                  </Button>
                )}
              </div>
            </EmptyHeader>
          </div>
        </Empty>
      </div>
    </SidebarInset>
  );
}
