import { expect, it } from "vite-plus/test";
import { apiModels } from "./driver.ts";
import type { ApiSettings } from "../settings.ts";

it("publishes configured models in the driver catalog before discovered models", () => {
  const settings: ApiSettings = {
    preset: "custom",
    protocol: "openai",
    enabled: true,
    apiKey: "",
    baseUrl: "https://api.example.test/v1",
    fetchModels: true,
    models: [{ slug: "first", name: "First model" }, { slug: "second" }],
  };
  expect(apiModels(settings, ["fetched", "first"])).toMatchObject([
    { slug: "first", name: "First model", isDefault: true, isCustom: true },
    { slug: "second", name: "second", isCustom: true },
    { slug: "fetched", name: "fetched", isCustom: false },
  ]);
});
