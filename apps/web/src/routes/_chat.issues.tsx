import { createFileRoute, redirect } from "@tanstack/react-router";
import { issuesSearchFromUrl } from "../components/issue/issuesSearch.logic";

export const Route = createFileRoute("/_chat/issues")({
  beforeLoad: ({ location }) => {
    throw redirect({
      to: "/settings/issues",
      search: issuesSearchFromUrl(location.search),
      replace: true,
    });
  },
});
