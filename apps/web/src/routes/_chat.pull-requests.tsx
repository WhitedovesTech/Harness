import { createFileRoute, redirect } from "@tanstack/react-router";
import { validatePullRequestsSearch } from "./_chat.settings.pull-requests";

export const Route = createFileRoute("/_chat/pull-requests")({
  beforeLoad: ({ location }) => {
    throw redirect({
      to: "/settings/pull-requests",
      search: validatePullRequestsSearch(location.search),
      replace: true,
    });
  },
});
