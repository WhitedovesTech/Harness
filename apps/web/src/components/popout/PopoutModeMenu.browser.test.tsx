import { scopeThreadRef } from "@ocean/client-runtime/environment";
import { EnvironmentId, ThreadId } from "@ocean/contracts";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { popoutKey } from "~/popout/popout.logic";
import { usePopoutStore } from "~/popout/popoutStore";

import "~/index.css";

const host = vi.hoisted(() => ({
  open: vi.fn(
    async (input: { mode: "floating" | "window" }): Promise<"floating" | "window" | null> =>
      input.mode,
  ),
  close: vi.fn(),
  pin: vi.fn(),
}));

vi.mock(import("~/popout/popoutHost"), () => ({
  openPopoutWindow: host.open,
  closePopoutWindow: host.close,
  pinPopoutWindow: host.pin,
  popoutCapabilities: () => ({ desktop: false, pictureInPicture: true }),
}));
vi.mock(import("~/components/ui/toast"), async (original) => {
  const actual = await original();
  return { ...actual, toastManager: { ...actual.toastManager, add: vi.fn() } };
});

import { toastManager } from "~/components/ui/toast";
import { PopoutModeMenu } from "./PopoutModeMenu";

const threadRef = scopeThreadRef(EnvironmentId.make("env-1"), ThreadId.make("thread-1"));
const notebook = { id: "notebook", kind: "notebook" } as const;
const key = popoutKey(threadRef, notebook.id);

function reset() {
  usePopoutStore.setState({ entries: {} });
  host.open.mockClear();
  host.close.mockClear();
  host.open.mockImplementation(async (input) => input.mode);
  vi.mocked(toastManager.add).mockClear();
}

const openMenu = (screen: Awaited<ReturnType<typeof render>>) =>
  userEvent.click(screen.getByRole("button", { name: "Show this tab in a window" }));

it("lists Floating, Side and Window, with Side chosen while the tab is in the panel", async () => {
  reset();
  await using screen = await render(
    <PopoutModeMenu threadRef={threadRef} surface={notebook} title="Notebook" />,
  );
  await openMenu(screen);

  await expect.element(screen.getByRole("menuitemradio", { name: "Floating" })).toBeVisible();
  await expect.element(screen.getByRole("menuitemradio", { name: "Window" })).toBeVisible();
  await expect
    .element(screen.getByRole("menuitemradio", { name: "Side" }))
    .toHaveAttribute("aria-checked", "true");
});

it("Floating opens a window for the tab and Side closes it again", async () => {
  reset();
  await using screen = await render(
    <PopoutModeMenu threadRef={threadRef} surface={notebook} title="Notebook" />,
  );
  await openMenu(screen);
  await userEvent.click(screen.getByRole("menuitemradio", { name: "Floating" }));

  await vi.waitFor(() => expect(usePopoutStore.getState().entries[key]?.mode).toBe("floating"));
  expect(host.open).toHaveBeenCalledWith(
    expect.objectContaining({ mode: "floating", label: "popout-notebook", title: "Notebook" }),
  );

  await openMenu(screen);
  await expect
    .element(screen.getByRole("menuitemradio", { name: "Floating" }))
    .toHaveAttribute("aria-checked", "true");
  await userEvent.click(screen.getByRole("menuitemradio", { name: "Side" }));

  await vi.waitFor(() => expect(usePopoutStore.getState().entries[key]).toBeUndefined());
  expect(host.close).toHaveBeenCalledWith("popout-notebook");
});

it("Window from Floating reopens as a window, and a blocked window leaves the tab in the panel", async () => {
  reset();
  await using screen = await render(
    <PopoutModeMenu threadRef={threadRef} surface={notebook} title="Notebook" />,
  );
  await openMenu(screen);
  await userEvent.click(screen.getByRole("menuitemradio", { name: "Floating" }));
  await vi.waitFor(() => expect(usePopoutStore.getState().entries[key]?.mode).toBe("floating"));

  await openMenu(screen);
  await userEvent.click(screen.getByRole("menuitemradio", { name: "Window" }));
  await vi.waitFor(() => expect(usePopoutStore.getState().entries[key]?.mode).toBe("window"));
  expect(host.close).toHaveBeenCalledWith("popout-notebook");

  host.open.mockImplementation(async () => null);
  usePopoutStore.setState({ entries: {} });
  await openMenu(screen);
  await userEvent.click(screen.getByRole("menuitemradio", { name: "Window" }));
  await vi.waitFor(() => expect(toastManager.add).toHaveBeenCalled());
  expect(usePopoutStore.getState().entries[key]).toBeUndefined();
});

it("a closed window returns the tab to the panel", async () => {
  reset();
  await using screen = await render(
    <PopoutModeMenu threadRef={threadRef} surface={notebook} title="Notebook" />,
  );
  await openMenu(screen);
  await userEvent.click(screen.getByRole("menuitemradio", { name: "Window" }));
  await vi.waitFor(() => expect(usePopoutStore.getState().entries[key]?.mode).toBe("window"));

  usePopoutStore.getState().returnLabelToSide("popout-notebook");

  await openMenu(screen);
  await expect
    .element(screen.getByRole("menuitemradio", { name: "Side" }))
    .toHaveAttribute("aria-checked", "true");
});

it("has no button on a tab that needs the whole chat around it", async () => {
  reset();
  await using screen = await render(
    <PopoutModeMenu threadRef={threadRef} surface={{ id: "diff", kind: "diff" }} title="Changes" />,
  );
  expect(screen.container.querySelector("button")).toBeNull();
});
