# Provider adapters and transports

Open [providers.html](./providers.html) ·
spec: [providers.archify.json](./providers.archify.json)

Every adapter implements one boundary and declares capabilities; orchestration
and clients never branch on provider names. The transport to the runtime is
the only real difference.

## Adapters

| Provider    | Main files                                                                                                                                                                                                                                                               | Transport                                |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------- |
| Codex       | [CodexAdapterV2.ts](../../apps/server/src/orchestration-v2/Adapters/CodexAdapterV2.ts), [CodexDriver.ts](../../apps/server/src/provider/Drivers/CodexDriver.ts)                                                                                                          | native app-server protocol               |
| Claude      | [ClaudeAdapterV2.ts](../../apps/server/src/orchestration-v2/Adapters/ClaudeAdapterV2.ts), [ClaudeDriver.ts](../../apps/server/src/provider/Drivers/ClaudeDriver.ts)                                                                                                      | native adapter (Agent SDK query runner)  |
| Cursor      | [adapter.ts](../../packages/provider-cursor/src/server/adapter.ts), [sdk.ts](../../packages/provider-cursor/src/server/sdk.ts)                                                                                                                                           | Cursor SDK / Agent SDK                   |
| Grok        | [adapter.ts](../../packages/provider-grok/src/server/adapter.ts), [acpSupport.ts](../../packages/provider-grok/src/server/acpSupport.ts)                                                                                                                                 | ACP over CLI process                     |
| OpenCode    | [adapter.ts](../../packages/provider-opencode/src/server/adapter.ts), [v2/adapter.ts](../../packages/provider-opencode/src/server/v2/adapter.ts)                                                                                                                         | OpenCode SDK / local runtime             |
| Antigravity | [AntigravityAdapterV2.ts](../../apps/server/src/orchestration-v2/Adapters/AntigravityAdapterV2.ts), [AntigravityDriver.ts](../../apps/server/src/provider/Drivers/AntigravityDriver.ts)                                                                                  | ACP over CLI process                     |
| Kiro        | [adapter.ts](../../packages/provider-kiro/src/server/adapter.ts), [acpSupport.ts](../../packages/provider-kiro/src/server/acpSupport.ts)                                                                                                                                 | ACP over CLI process                     |
| Pi          | [adapter.ts](../../packages/provider-pi/src/server/adapter.ts), [rpc.ts](../../packages/provider-pi/src/server/rpc.ts)                                                                                                                                                   | RPC over CLI process (reference package) |
| Muse        | [adapter.ts](../../packages/provider-muse/src/server/adapter.ts), [sdk.ts](../../packages/provider-muse/src/server/sdk.ts)                                                                                                                                               | native SDK / protocol                    |
| fx          | [adapter.ts](../../packages/provider-fx/src/server/adapter.ts), [acpSupport.ts](../../packages/provider-fx/src/server/acpSupport.ts)                                                                                                                                     | ACP over CLI process                     |
| API (new)   | [adapter.ts](../../packages/provider-api/src/server/adapter.ts), [agentLoop.ts](../../packages/provider-api/src/server/agentLoop.ts), [openai.ts](../../packages/provider-api/src/server/openai.ts), [anthropic.ts](../../packages/provider-api/src/server/anthropic.ts) | HTTP/SSE — no CLI process                |
| Generic ACP | [provider-acp adapter.ts](../../packages/provider-acp/src/server/adapter.ts), [provider-acp-registry adapter.ts](../../packages/provider-acp-registry/src/server/adapter.ts)                                                                                             | generic ACP, strict spec                 |

Boundary: [ProviderAdapter.ts](../../packages/provider-core/src/server/ProviderAdapter.ts) ·
host capabilities: [ProviderHost.ts](../../packages/provider-core/src/server/ProviderHost.ts) ·
registration: [builtInDrivers.ts](../../apps/server/src/provider/builtInDrivers.ts)
(which also registers a DeepSeek driver) ·
model catalog: [model-manifest.json](../../apps/server/src/provider/model-manifest.json) ·
prose: [03_providers.md](../internals/03_providers.md)

## Why it's built this way

- Protocol, permission, and capability quirks live at the adapter boundary; the rest of the system reads declared capabilities, never provider names.
- Routing is by provider _instance_, not driver kind, so two accounts on the same driver never share mutable session state or credentials.
- Generic ACP follows the spec strictly for non-first-party agents — no vendor extensions or agent-id checks in the shared adapter; missing capabilities degrade through declared capabilities instead.
- Declare only what the provider actually supports (fork, rollback, steering, subagents): a capability left enabled that fails at runtime is a bug, and permission modes are never emulated.
- The `api` provider has no local CLI: Ocean owns the agent loop (tools, compaction, MCP client) and streams over HTTP — see [agentLoop.ts](../../packages/provider-api/src/server/agentLoop.ts).
- Health checks stay passive — background probes must not open sessions that start MCP servers, run hooks, or launch login flows.
