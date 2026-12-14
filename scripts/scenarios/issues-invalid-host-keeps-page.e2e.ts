import { expect } from "e2e";

import { test, WEB } from "./ocean.ts";

test("An invalid host filter keeps the Issues page open", WEB, async ({ ocean, app, browser }) => {
  await ocean.project("demo");
  await ocean.open("/issues?host=true");

  await app.screenshot("issues-invalid-host");
  await expect(browser.locator("h1")).toHaveText("Issues");
});
