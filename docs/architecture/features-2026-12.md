# Features landed Dec 2026 (map)

Open [features-2026-12.html](./features-2026-12.html) ·
spec: [features-2026-12.archify.json](./features-2026-12.archify.json)

Where the December 2026 work lives. Each feature follows the repo's usual
shape: a server service + contracts + (where agents need it) MCP tools, then
the web surface.

## API provider

- [packages/provider-api/src/server/adapter.ts](../../packages/provider-api/src/server/adapter.ts), [agentLoop.ts](../../packages/provider-api/src/server/agentLoop.ts), [driver.ts](../../packages/provider-api/src/server/driver.ts) — minimal agent loop over HTTP/SSE ([openai.ts](../../packages/provider-api/src/server/openai.ts), [anthropic.ts](../../packages/provider-api/src/server/anthropic.ts), [tools.ts](../../packages/provider-api/src/server/tools.ts), [mcpClient.ts](../../packages/provider-api/src/server/mcpClient.ts))
- Registered in [builtInDrivers.ts](../../apps/server/src/provider/builtInDrivers.ts); settings UI in [ApiModelsSettings.tsx](../../apps/web/src/components/settings/ApiModelsSettings.tsx)

## Subagent limits

- Enforcement: [apps/server/src/mcp/DelegationGuard.ts](../../apps/server/src/mcp/DelegationGuard.ts); limits in [packages/contracts/src/settings.ts](../../packages/contracts/src/settings.ts); instructions via [orchestrationInstructions.ts](../../packages/provider-core/src/server/orchestrationInstructions.ts)
- UI: [SubagentsSettingsPanel.tsx](../../apps/web/src/components/settings/SubagentsSettingsPanel.tsx), route [\_chat.settings.subagents.tsx](../../apps/web/src/routes/_chat.settings.subagents.tsx)

## Lean / Guided

- Server: [RuntimePolicy.ts](../../apps/server/src/orchestration-v2/RuntimePolicy.ts), [ProviderTurnStartService.ts](../../apps/server/src/orchestration-v2/ProviderTurnStartService.ts); resolver/instructions: [runtimeInstructions.ts](../../packages/provider-core/src/server/runtimeInstructions.ts), [contextLevel.ts](../../packages/provider-core/src/contextLevel.ts)
- UI: [ComposerContextLevel.tsx](../../apps/web/src/components/chat/ComposerContextLevel.tsx); rule: [03_providers.md](../internals/03_providers.md) (_Context level_)

## Notebook (per-project)

- Server: [ProjectNotebookService.ts](../../apps/server/src/project/ProjectNotebookService.ts) (with revisions); contracts: [projectNotebook.ts](../../packages/contracts/src/projectNotebook.ts); MCP project tools: [tools.ts](../../apps/server/src/mcp/toolkits/project/tools.ts)
- UI: [ProjectNotebookPanel.tsx](../../apps/web/src/components/notebook/ProjectNotebookPanel.tsx); user doc: [docs/user/notebook.md](../../docs/user/notebook.md)

## Temp folder

- Server: [TempStoreService.ts](../../apps/server/src/temp/TempStoreService.ts); contracts: [tempStore.ts](../../packages/contracts/src/tempStore.ts); MCP project tools: [tools.ts](../../apps/server/src/mcp/toolkits/project/tools.ts)
- UI: [TempSettingsPanel.tsx](../../apps/web/src/components/settings/TempSettingsPanel.tsx), client state [temp.ts](../../packages/client-runtime/src/state/temp.ts); user doc: [docs/user/temp-folder.md](../../docs/user/temp-folder.md)

## Pull requests & issues in Settings

- Routes: [\_chat.settings.pull-requests.tsx](../../apps/web/src/routes/_chat.settings.pull-requests.tsx), [\_chat.settings.issues.tsx](../../apps/web/src/routes/_chat.settings.issues.tsx)
- Pages unchanged: [PullRequestsPage.tsx](../../apps/web/src/components/pullRequest/PullRequestsPage.tsx), [IssuesPage.tsx](../../apps/web/src/components/issue/IssuesPage.tsx); navigation/search in [SettingsSidebarNav.tsx](../../apps/web/src/components/settings/SettingsSidebarNav.tsx)

## Control admin redesign

- [apps/control/src/adminView.ts](../../apps/control/src/adminView.ts) (grouped navigation + overview), [http.ts](../../apps/control/src/http.ts), [admin.css](../../apps/control/public/admin.css); entry point [main.ts](../../apps/control/src/main.ts)

## Why it's built this way

- New capabilities are server services with contract types first, then MCP tools and UI — so agents, web, and mobile reach the same behaviour through the same guarded RPC boundary.
- The API provider reuses the ProviderAdapter boundary instead of a side channel: orchestration still sees capabilities and sessions, only the transport (HTTP vs CLI) changes.
- Subagent limits are enforced at delegation time on the server, which is why every provider shows the user's limits rather than each adapter re-implementing them.
- Lean/Guided is a per-thread `runtimePolicy.contextLevel` resolved for the provider/model before instructions are built: Lean drops Ocean's prose but never the MCP tools, and Guided→Lean is refused once Guided prose has been carried ([03_providers.md](../internals/03_providers.md)).
- Notebook and Temp are per-project server stores with revisions/keep-remove semantics exposed both as RPC (Settings/panel UI) and MCP project tools (agents) — one store, two surfaces.
- PRs/Issues moved _routes_, not components: Settings becomes the home for repo tooling without duplicating the pages.
