import { createFileRoute } from "@tanstack/react-router";
import { SubagentsSettingsPanel } from "../components/settings/SubagentsSettingsPanel";

export const Route = createFileRoute("/_chat/settings/subagents")({
  component: SubagentsSettingsPanel,
});
