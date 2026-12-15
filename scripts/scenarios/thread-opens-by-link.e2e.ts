import { expect } from "e2e";

import { test, WEB } from "./ocean.ts";

test(
  "A seeded thread opens by its link and shows its history",
  WEB,
  async ({ ocean, app, screen }) => {
    const project = await ocean.project("demo");
    const thread = await ocean.thread({
      project,
      title: "Earlier work",
      messages: ["first", "second"],
    });
    await ocean.open(thread);

    await expect(screen.getByText("second fixture turn complete", { exact: false })).toBeVisible();
    await app.screenshot("thread");
  },
);
