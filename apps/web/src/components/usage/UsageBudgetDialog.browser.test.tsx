import { EnvironmentId } from "@ocean/contracts";
import { describe, expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import "~/index.css";
import { render } from "../../../test/render";
import { UsageBudgetDialog } from "./UsageBudgetDialog";

const update = vi.hoisted(() => vi.fn());
vi.mock("../../hooks/useSettings", () => ({ useUpdateEnvironmentSettings: () => update }));

describe("local quota dialog", () => {
  it("creates, edits, and clears a model quota", async () => {
    update.mockClear();
    const props = {
      environmentId: EnvironmentId.make("desk"),
      driver: "deepseek",
      model: "chat",
      targetLabel: "chat",
      onOpenChange: vi.fn(),
    };
    await using screen = await render(<UsageBudgetDialog {...props} budget={undefined} />);
    await page.getByLabelText("Limit", { exact: true }).fill("2000");
    await page.getByRole("button", { name: "Set quota" }).click();
    expect(update).toHaveBeenLastCalledWith({
      usageBudgets: {
        "deepseek:chat": { period: "monthly", metric: "tokens", limit: 2000, enabled: true },
      },
    });
    await screen.rerender(
      <UsageBudgetDialog
        key="edit"
        {...props}
        budget={{ period: "daily", metric: "tokens", limit: 3000, enabled: true }}
      />,
    );
    await page.getByLabelText("Limit", { exact: true }).fill("4000");
    await page.getByRole("button", { name: "Save quota" }).click();
    expect(update).toHaveBeenLastCalledWith({
      usageBudgets: {
        "deepseek:chat": { period: "daily", metric: "tokens", limit: 4000, enabled: true },
      },
    });
    await page.getByRole("button", { name: "Clear quota" }).click();
    expect(update).toHaveBeenLastCalledWith({ usageBudgets: { "deepseek:chat": null } });
  });
});
