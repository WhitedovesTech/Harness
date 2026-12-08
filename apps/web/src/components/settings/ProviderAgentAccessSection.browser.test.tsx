import {
  DEFAULT_SERVER_SETTINGS,
  EnvironmentId,
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
} from "@ocean/contracts";
import { expect, it, vi } from "vite-plus/test";

import { render } from "../../../test/render";

vi.mock(import("../../hooks/useSettings"), async (importOriginal) => ({
  ...(await importOriginal()),
  useEnvironmentSettings: (() => ({
    ...DEFAULT_SERVER_SETTINGS,
    enableAgentBrowserAccess: false,
  })) as never,
}));

import { ProviderAgentAccessSection } from "./ProviderAgentAccessSection";

const provider = (supportedRuntimeModes?: ServerProvider["supportedRuntimeModes"]) =>
  ({
    instanceId: ProviderInstanceId.make("codex"),
    driver: ProviderDriverKind.make("codex"),
    supportedRuntimeModes,
  }) as ServerProvider;

it("lists the permission modes a provider supports and the MCP tools agents get", async () => {
  await using screen = await render(
    <ProviderAgentAccessSection
      environmentId={EnvironmentId.make("env")}
      provider={provider(["approval-required", "full-access"])}
    />,
  );
  await expect.element(screen.getByText("Supervised")).toBeVisible();
  await expect.element(screen.getByText("Full access")).toBeVisible();
  expect(screen.getByText("Auto-accept edits").elements()).toHaveLength(0);
  await expect.element(screen.getByText("Pull requests")).toBeVisible();
  // The user withheld browser access, so agents do not get it.
  expect(screen.getByText("Browser preview").elements()).toHaveLength(0);
});

it("offers every mode when the provider reports none", async () => {
  await using screen = await render(
    <ProviderAgentAccessSection environmentId={EnvironmentId.make("env")} provider={provider()} />,
  );
  await expect.element(screen.getByText("Auto-accept edits")).toBeVisible();
});
