import { createFileRoute } from "@tanstack/react-router";
import { useGT } from "gt-react";

import { PopoutPage } from "../components/popout/PopoutPage";
import { parsePopoutTarget } from "../popout/popout.logic";

const text = (value: unknown) => (typeof value === "string" ? value : undefined);

// The page a pop-out window loads: one tab of one thread, with no sidebar around it.
export const Route = createFileRoute("/popout/$kind")({
  validateSearch: (search: Record<string, unknown>) => ({
    env: text(search.env),
    thread: text(search.thread),
    surface: text(search.surface),
    resource: text(search.resource),
    terminals: text(search.terminals),
    active: text(search.active),
    path: text(search.path),
  }),
  component: function PopoutRoute() {
    const gt = useGT();
    const { kind } = Route.useParams();
    const search = Route.useSearch();
    const target = parsePopoutTarget(kind, search);
    if (target === null) {
      return (
        <p className="p-6 text-sm text-muted-foreground">
          {gt("This window has nothing to show.")}
        </p>
      );
    }
    return <PopoutPage target={target} />;
  },
});
