import { FolderPlusIcon } from "lucide-react";
import { useGT } from "gt-react";
import { useState, type DragEvent, type ReactNode } from "react";

import { splitTransferredFiles } from "../chat/workspaceFileDrop";
import { setFileDragActive } from "../Sidebar.logic";
import { toastManager } from "../ui/toast";
import { stackedThreadToast } from "../ui/toastHelpers";

function isFileDrag(event: DragEvent) {
  return event.dataTransfer.types.includes("Files");
}

/**
 * Folders dropped from the OS file manager open as projects, like `ocean <dir>`.
 * Thread rows take file drops for themselves by calling preventDefault first;
 * this zone then stays hidden and only picks up folders from the drop.
 * Browsers expose no absolute paths, so folders can't be added from here.
 */
export function SidebarFolderDrop(props: { children: ReactNode }) {
  const gt = useGT();
  const [isActive, setIsActive] = useState(false);
  const setActive = (active: boolean) => setFileDragActive(setIsActive, active);

  const onDragOver = (event: DragEvent) => {
    if (!isFileDrag(event)) return;
    if (event.defaultPrevented) {
      setActive(false);
      return;
    }
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
    setActive(true);
  };

  return (
    <div
      className="relative flex min-h-0 flex-1 flex-col"
      onDragEnter={onDragOver}
      onDragOver={onDragOver}
      onDragLeave={(event) => {
        if (!isFileDrag(event)) return;
        if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
        setActive(false);
      }}
      onDrop={(event) => {
        if (!isFileDrag(event)) return;
        const claimedByRow = event.defaultPrevented;
        event.preventDefault();
        setActive(false);
        const { files, folders } = splitTransferredFiles(event.dataTransfer);
        if (folders.length > 0) {
          toastManager.add(
            stackedThreadToast({
              type: "info",
              title: gt("Dropping folders needs the desktop app"),
              description: gt(
                "Browsers do not share folder paths. Use Add project to choose a folder.",
              ),
            }),
          );
        }
        if (files.length > 0 && !claimedByRow) {
          toastManager.add(
            stackedThreadToast({
              type: "info",
              title: gt("Only folders can be added as projects"),
              description: gt("Drop files on a thread to attach them."),
            }),
          );
        }
      }}
    >
      {props.children}
      {isActive ? (
        <div
          aria-hidden
          className="pointer-events-none absolute inset-1.5 z-30 flex flex-col items-center justify-center gap-2 rounded-lg px-4 text-center bg-sidebar/90 text-sm text-sidebar-foreground ring-1 ring-inset ring-primary/70"
        >
          <FolderPlusIcon className="size-5 text-sidebar-muted-foreground" />
          {gt("Dropping folders needs the desktop app")}
        </div>
      ) : null}
    </div>
  );
}
