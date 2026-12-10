import { createFileRoute } from "@tanstack/react-router";
import { TempSettingsPanel } from "../components/settings/TempSettingsPanel";

export const Route = createFileRoute("/_chat/settings/temp")({
  component: TempSettingsPanel,
});
