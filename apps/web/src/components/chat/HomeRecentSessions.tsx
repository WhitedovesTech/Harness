import { useGT } from "gt-react";
import { useNavigate } from "@tanstack/react-router";

import { useVisibleThreadShells } from "../../state/entities";
import { buildThreadRouteParams } from "../../threadRoutes";
import { RelativeTime } from "../RelativeTime";

/** Recent-session cards under the Home prompt bar. */
export function HomeRecentSessions() {
  const gt = useGT();
  const navigate = useNavigate();
  const threads = useVisibleThreadShells();
  const recent = threads
    .filter((thread) => thread.archivedAt === null)
    .toSorted((left, right) => right.updatedAt.localeCompare(left.updatedAt))
    .slice(0, 6);
  if (recent.length === 0) return null;
  return (
    <section aria-label={gt("Recent sessions")} className="mt-8 w-full">
      <h2 className="mb-2 text-left text-xs font-semibold tracking-wide text-muted-foreground uppercase">
        {gt("Recent sessions")}
      </h2>
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
        {recent.map((thread) => (
          <button
            key={`${thread.environmentId}:${thread.id}`}
            type="button"
            onClick={() =>
              void navigate({
                to: "/$environmentId/$threadId",
                params: buildThreadRouteParams({
                  environmentId: thread.environmentId,
                  threadId: thread.id,
                }),
              })
            }
            className="min-w-0 cursor-pointer rounded-xl border border-border/60 bg-card/60 p-3 text-left transition-colors duration-150 hover:bg-accent/60 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
          >
            <span className="block truncate text-sm font-medium text-foreground">
              {thread.title}
            </span>
            <span className="mt-1 block text-xs text-muted-foreground">
              <RelativeTime timestamp={thread.updatedAt} />
            </span>
          </button>
        ))}
      </div>
    </section>
  );
}
