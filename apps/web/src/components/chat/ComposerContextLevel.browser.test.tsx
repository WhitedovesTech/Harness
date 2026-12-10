import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { render } from "../../../test/render";
import { ComposerContextLevel } from "./ComposerContextLevel";

it("shows the resolved level, selects Guided, and locks Lean after a guided turn", async () => {
  const onSelect = vi.fn();
  await using screen = await render(
    <ComposerContextLevel
      level="auto"
      guidedTurnSeen={false}
      provider="codex"
      model="gpt-6-sol"
      disabled={false}
      onSelect={onSelect}
    />,
    { router: false },
  ); // no routes involved
  await userEvent.click(screen.getByRole("button", { name: "Auto (Lean)" }));
  await userEvent.click(page.getByRole("menuitem", { name: "Guided" }));
  expect(onSelect).toHaveBeenCalledWith("guided");
  await screen.rerender(
    <ComposerContextLevel
      level="guided"
      guidedTurnSeen
      provider="codex"
      model="gpt-6-sol"
      disabled={false}
      onSelect={onSelect}
    />,
  );
  await userEvent.click(screen.getByRole("button", { name: "Guided" }));
  await expect
    .element(page.getByRole("menuitem", { name: "Lean" }))
    .toHaveAttribute("aria-disabled", "true");
});
