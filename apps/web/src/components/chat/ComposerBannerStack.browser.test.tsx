import { GaugeIcon, InfoIcon } from "lucide-react";
import type { ReactNode } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";

import { RunId } from "@ocean/contracts";
import { render } from "../../../test/render";
import { InlineButton } from "../ui/button";
import { ComposerBanner } from "./ComposerBanner";
import {
  ComposerBannerStack,
  NoticeText,
  type ComposerBannerStackItem,
} from "./ComposerBannerStack";
import { usageLimitRecoveryBannerItem } from "./UsageLimitRecoveryBanner";

function notice(title: string, group?: ComposerBannerStackItem["group"]): ComposerBannerStackItem {
  return { id: title, variant: "default", icon: <InfoIcon />, title, ...(group ? { group } : {}) };
}

it("puts machine notices first, whatever order the notices arrive in", async () => {
  await using screen = await render(
    <ComposerBannerStack items={[notice("Branch changed"), notice("Offline", "environment")]} />,
  );

  expect(screen.container.textContent).toBe("OfflineBranch changed");
});

it("leaves the next attachment its own top edge when there are no notices", async () => {
  await using screen = await render(
    <ComposerBanner.Column>
      <ComposerBannerStack items={[]} />
      <ComposerBanner.Attachment>
        <ComposerBanner.Root data-testid="drawer">Approval</ComposerBanner.Root>
      </ComposerBanner.Attachment>
    </ComposerBanner.Column>,
  );

  const surface = getComputedStyle(screen.getByTestId("drawer").element(), "::before");
  expect(surface.borderTopWidth).toBe("1px");
  expect(surface.borderTopLeftRadius).not.toBe("0px");
});

function noticeRow(width: string, children: ReactNode) {
  return (
    <div data-testid="row" className="flex items-center gap-1.5" style={{ width }}>
      <NoticeText detailsLabel="Show details" className="min-w-0 truncate">
        {children}
      </NoticeText>
    </div>
  );
}

it("leaves out the details button when only a link's hit area reaches past the text", async () => {
  // Phones lay out in device pixels, so a range can measure one float32 step (2^-17 px at
  // this size) wider than its element. Headless Chromium's rects agree exactly.
  const rangeRect = Range.prototype.getBoundingClientRect;
  using _rangeRect = vi
    .spyOn(Range.prototype, "getBoundingClientRect")
    .mockImplementation(function (this: Range) {
      const rect = rangeRect.call(this);
      return new DOMRect(rect.x, rect.y, rect.width + 2 ** -17, rect.height);
    });
  // The flicker is a details button that mounts and then unmounts, so record every insertion.
  const inserted: Node[] = [];
  using observing = new DisposableStack();
  const mutations = new MutationObserver((records) =>
    inserted.push(...records.flatMap((record) => [...record.addedNodes])),
  );
  mutations.observe(document.body, { childList: true, subtree: true });
  observing.defer(() => mutations.disconnect());
  await using screen = await render(
    noticeRow(
      "20rem",
      <>
        Needs input{" "}
        <button type="button" className="relative after:absolute after:-inset-x-10 after:inset-y-0">
          Review
        </button>
      </>,
    ),
  );

  await expect.element(screen.getByText("Review")).toBeVisible();
  const details = [
    ...inserted,
    ...mutations.takeRecords().flatMap((record) => [...record.addedNodes]),
  ].filter(
    (node) =>
      node instanceof Element &&
      (node.matches('[aria-label="Show details"]') ||
        node.querySelector('[aria-label="Show details"]')),
  );
  expect(details).toEqual([]);
});

it("shows the details button while text or nested text is cut, until it fits again", async () => {
  await using screen = await render(noticeRow("4rem", "Waiting on a subagent with a long name"));
  const details = screen.getByRole("button", { name: "Show details" });
  await expect.element(details).toBeInTheDocument();

  await screen.rerender(noticeRow("4rem", "Ready"));
  await expect.element(details).not.toBeInTheDocument();

  await screen.rerender(noticeRow("4rem", "Waiting on a subagent with a long name"));
  await expect.element(details).toBeInTheDocument();

  screen.getByTestId("row").element().style.width = "40rem";
  await expect.element(details).not.toBeInTheDocument();

  await screen.rerender(
    noticeRow(
      "40rem",
      <span className="inline-block max-w-16 truncate align-bottom">A long nested name</span>,
    ),
  );
  await expect.element(details).toBeInTheDocument();

  await screen.rerender(
    <ComposerBanner.Root>
      {noticeRow("4rem", "Waiting on a subagent with a long name")}
    </ComposerBanner.Root>,
  );
  await expect.element(details).toBeInTheDocument();
  await screen.rerender(<ComposerBanner.Root>{noticeRow("4rem", "Ready")}</ComposerBanner.Root>);
  await expect.element(details).not.toBeInTheDocument();
});

it("opens the details of a long notice right above its button", async () => {
  const viewport = { width: window.innerWidth, height: window.innerHeight };
  await page.viewport(1280, 800);
  await using _viewport = {
    [Symbol.asyncDispose]: () => page.viewport(viewport.width, viewport.height),
  };
  const script = Array.from({ length: 400 }, (_, line) => `echo "line ${line}"`).join("\n");
  const container = document.createElement("div");
  container.style.cssText = "position: fixed; bottom: 4rem; right: 4rem;";
  await using screen = await render(noticeRow("40rem", script), { container });
  const details = screen.getByRole("button", { name: "Show details" });
  await userEvent.hover(details);
  const popup = page.getByLabelText("Notice details");
  await expect.element(popup).toBeVisible();

  // A positioner sized to the unscrolled text flips beside the button and covers it.
  await vi.waitFor(() => {
    const gap =
      details.element().getBoundingClientRect().top -
      popup.element().getBoundingClientRect().bottom;
    expect(gap).toBeGreaterThanOrEqual(0);
    expect(gap).toBeLessThan(8);
  });
});

it("stacks wide shoulder tabs above banners and shows one details trigger without action overflow", async () => {
  const usageLimitItem: ComposerBannerStackItem = {
    id: "usage-limit-recovery:run-1",
    variant: "warning",
    group: "environment",
    icon: <GaugeIcon />,
    title: "Usage limit reached",
    description: "Resets 9:50pm",
    actions: (
      <span className="flex min-w-0 max-w-full flex-wrap items-center gap-x-3 gap-y-1 px-1 [--inline-button-text-align:start] [--inline-button-white-space:normal] [&_[data-slot=inline-button]]:max-w-full">
        <InlineButton touchTarget="padded">Resume at reset</InlineButton>
        <InlineButton touchTarget="padded">Snooze until reset</InlineButton>
      </span>
    ),
  };

  function dockTree(width: string) {
    return (
      <div data-testid="host" className="[--chat-composer-drawer-inset:1.375rem]" style={{ width }}>
        <ComposerBanner.Dock data-testid="dock">
          <ComposerBanner.Tabs data-testid="tabs">
            <ComposerBanner.Root
              density="comfortable"
              width="content"
              data-composer-shoulder-tab
              data-testid="agents-tab"
            >
              <ComposerBanner.Row render={<button type="button" />}>
                <ComposerBanner.Content>
                  <span className="truncate">
                    2 agents running · 13 done · 3 failed · 2 stopped
                  </span>
                </ComposerBanner.Content>
              </ComposerBanner.Row>
            </ComposerBanner.Root>
            <ComposerBanner.Root
              density="comfortable"
              width="content"
              data-composer-shoulder-tab
              data-testid="stash-tab"
              className="ml-auto shrink-0"
            >
              <ComposerBanner.Row render={<button type="button" />}>
                <ComposerBanner.Content>Stash</ComposerBanner.Content>
                <ComposerBanner.Actions>
                  <ComposerBanner.Count>2</ComposerBanner.Count>
                </ComposerBanner.Actions>
              </ComposerBanner.Row>
            </ComposerBanner.Root>
          </ComposerBanner.Tabs>
          <ComposerBanner.Column>
            <ComposerBannerStack items={[usageLimitItem]} />
          </ComposerBanner.Column>
        </ComposerBanner.Dock>
      </div>
    );
  }

  await using screen = await render(dockTree("520px"));

  const dockEl = screen.getByTestId("dock").element();
  const tabsEl = screen.getByTestId("tabs").element();
  const agentsTabEl = screen.getByTestId("agents-tab").element();
  const bannerEl = dockEl.querySelector<HTMLElement>(
    '[data-slot="composer-banner"][data-variant="warning"]',
  );
  expect(bannerEl).not.toBeNull();

  const assertGeometry = () => {
    const dockRect = dockEl.getBoundingClientRect();
    const bannerRect = bannerEl!.getBoundingClientRect();
    const tabRect = agentsTabEl.getBoundingClientRect();
    expect(Math.abs(bannerRect.width - dockEl.clientWidth)).toBeLessThanOrEqual(1);
    expect(tabRect.top).toBeLessThan(bannerRect.top);
    expect(tabRect.left).toBeGreaterThanOrEqual(bannerRect.left - 1);
    expect(tabRect.right).toBeLessThanOrEqual(bannerRect.right + 1);
    expect(getComputedStyle(tabsEl).paddingLeft).toBe("16px");
    for (const label of ["Resume at reset", "Snooze until reset"]) {
      const btnRect = screen.getByRole("button", { name: label }).element().getBoundingClientRect();
      expect(btnRect.left).toBeGreaterThanOrEqual(bannerRect.left - 1);
      expect(btnRect.right).toBeLessThanOrEqual(bannerRect.right + 1);
    }
    expect(dockRect.width).toBeGreaterThan(0);
  };

  await vi.waitFor(assertGeometry);

  await screen.rerender(dockTree("360px"));
  await vi.waitFor(assertGeometry);

  const detailsButton = screen.getByRole("button", { name: "Show details: Usage limit reached" });
  await expect.element(detailsButton).toBeInTheDocument();
  const detailsButtons = screen.container.querySelectorAll(
    '[aria-label="Show details: Usage limit reached"]',
  );
  expect(detailsButtons.length).toBe(1);

  await userEvent.hover(detailsButton);
  const popup = page.getByLabelText("Notice details");
  await expect.element(popup).toBeVisible();
  await expect.element(popup.getByText("Usage limit reached")).toBeVisible();
  await expect.element(popup.getByText("Resets 9:50pm")).toBeVisible();

  await screen.rerender(dockTree("180px"));
  await vi.waitFor(assertGeometry);
  await expect.element(detailsButton).toBeInTheDocument();
  expect(
    screen.container.querySelectorAll('[aria-label="Show details: Usage limit reached"]').length,
  ).toBe(1);
});

it("keeps real usage limit recovery actions inside ultra-narrow banners", async () => {
  const realItem = usageLimitRecoveryBannerItem({
    runId: RunId.make("run-1"),
    errorCode: null,
    resetAt: "2099-10-20T17:30:00.000Z",
    stoppedAt: "2026-10-20T12:00:00.000Z",
    settled: false,
    requestPending: false,
    snoozedUntil: null,
    recovery: null,
    timestampFormat: "24-hour",
    onChange: async () => {},
  });

  await using screen = await render(
    <div className="[--chat-composer-drawer-inset:1.375rem]" style={{ width: "180px" }}>
      <ComposerBanner.Dock data-testid="dock">
        <ComposerBanner.Column>
          <ComposerBannerStack items={[realItem]} />
        </ComposerBanner.Column>
      </ComposerBanner.Dock>
    </div>,
  );

  const bannerEl = screen
    .getByTestId("dock")
    .element()
    .querySelector<HTMLElement>('[data-slot="composer-banner"][data-variant="warning"]');
  expect(bannerEl).not.toBeNull();
  await vi.waitFor(() => {
    const bannerRect = bannerEl!.getBoundingClientRect();
    for (const label of ["Resume at reset", "Snooze until reset"]) {
      const btnRect = screen.getByRole("button", { name: label }).element().getBoundingClientRect();
      expect(btnRect.left).toBeGreaterThanOrEqual(bannerRect.left - 1);
      expect(btnRect.right).toBeLessThanOrEqual(bannerRect.right + 1);
    }
  });
});

it("truncates wide agents tab next to stash badge when no banners are attached", async () => {
  await using screen = await render(
    <div className="[--chat-composer-drawer-inset:1.375rem]" style={{ width: "360px" }}>
      <ComposerBanner.Dock data-testid="dock">
        <ComposerBanner.Tabs data-testid="tabs">
          <ComposerBanner.Root
            density="comfortable"
            width="content"
            data-composer-shoulder-tab
            data-testid="agents-tab"
          >
            <ComposerBanner.Row render={<button type="button" />}>
              <ComposerBanner.Content>
                <span className="truncate">2 agents running · 13 done · 3 failed · 2 stopped</span>
              </ComposerBanner.Content>
            </ComposerBanner.Row>
          </ComposerBanner.Root>
          <ComposerBanner.Root
            density="comfortable"
            width="content"
            data-composer-shoulder-tab
            data-testid="stash-tab"
            className="ml-auto shrink-0"
          >
            <ComposerBanner.Row render={<button type="button" />}>
              <ComposerBanner.Content>Stash</ComposerBanner.Content>
              <ComposerBanner.Actions>
                <ComposerBanner.Count>2</ComposerBanner.Count>
              </ComposerBanner.Actions>
            </ComposerBanner.Row>
          </ComposerBanner.Root>
        </ComposerBanner.Tabs>
        <ComposerBanner.Column />
      </ComposerBanner.Dock>
    </div>,
  );

  const dockEl = screen.getByTestId("dock").element();
  const tabsEl = screen.getByTestId("tabs").element();
  const agentsTabEl = screen.getByTestId("agents-tab").element();
  const stashTabEl = screen.getByTestId("stash-tab").element();

  await vi.waitFor(() => {
    const dockRect = dockEl.getBoundingClientRect();
    const tabRect = agentsTabEl.getBoundingClientRect();
    const stashRect = stashTabEl.getBoundingClientRect();
    expect(tabRect.right).toBeLessThanOrEqual(stashRect.left + 1);
    expect(stashRect.right).toBeLessThanOrEqual(dockRect.right + 1);
    expect(getComputedStyle(tabsEl).paddingLeft).toBe("0px");
  });
});
