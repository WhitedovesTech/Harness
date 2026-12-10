import { createFileRoute } from "@tanstack/react-router";
import { BeastModeSettingsPanel } from "../components/settings/BeastModeSettingsPanel";

export const Route = createFileRoute("/_chat/settings/beast-mode")({
  component: BeastModeSettingsPanel,
});
