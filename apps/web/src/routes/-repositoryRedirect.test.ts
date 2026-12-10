import { isRedirect } from "@tanstack/react-router";
import { describe, expect, it } from "vite-plus/test";
import { Route as OldPullRequests } from "./_chat.pull-requests";
import { Route as OldIssues } from "./_chat.issues";

describe("legacy repository routes", () => {
  it.each([
    [OldPullRequests, "/settings/pull-requests", { state: "merged", q: "fix" }],
    [OldIssues, "/settings/issues", { status: "closed", q: "login" }],
  ] as const)("redirects with the original search", (route, destination, search) => {
    let result: unknown;
    try {
      route.options.beforeLoad?.({ location: { search } } as never);
    } catch (error) {
      result = error;
    }
    expect(isRedirect(result)).toBe(true);
    if (!isRedirect(result)) throw new Error("Expected redirect");
    expect(result.options.to).toBe(destination);
    expect(result.options.search).toMatchObject(search);
    expect(result.options.replace).toBe(true);
  });
});
