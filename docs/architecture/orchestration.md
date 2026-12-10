# Orchestration (event-sourced server core)

Open [orchestration.html](./orchestration.html) ·
spec: [orchestration.archify.json](./orchestration.archify.json)

Shows the command → event → effect loop: the Orchestrator decides, EventSink
commits, the EffectWorker acts afterwards, and provider/MCP traffic re-enters
as new commands.

## Key files

- [apps/server/src/orchestration-v2/Orchestrator.ts](../../apps/server/src/orchestration-v2/Orchestrator.ts) — serializes commands, decides events, no I/O
- [apps/server/src/orchestration-v2/EventSink.ts](../../apps/server/src/orchestration-v2/EventSink.ts) — events + projections + receipts + outbox in one transaction
- [apps/server/src/orchestration-v2/ProjectionStore.ts](../../apps/server/src/orchestration-v2/ProjectionStore.ts) — persisted read model
- [apps/server/src/orchestration-v2/EffectWorker.ts](../../apps/server/src/orchestration-v2/EffectWorker.ts) and [EffectOutbox.ts](../../apps/server/src/orchestration-v2/EffectOutbox.ts) — post-commit side effects
- [apps/server/src/orchestration-v2/ProviderSessionManager.ts](../../apps/server/src/orchestration-v2/ProviderSessionManager.ts) and [ProviderAdapterRegistry.ts](../../apps/server/src/orchestration-v2/ProviderAdapterRegistry.ts)
- [apps/server/src/orchestration-v2/ProviderEventIngestor.ts](../../apps/server/src/orchestration-v2/ProviderEventIngestor.ts) — provider events back into orchestration
- MCP surface: [apps/server/src/mcp/OrchestratorMcpService.ts](../../apps/server/src/mcp/OrchestratorMcpService.ts), [apps/server/src/mcp/McpHttpServer.ts](../../apps/server/src/mcp/McpHttpServer.ts)
- Wire types: [packages/contracts/src/orchestrationV2.ts](../../packages/contracts/src/orchestrationV2.ts)
- Prose: [01_architecture.md](../internals/01_architecture.md) (_Durable intent and side effects_), [00_glossary.md](../internals/00_glossary.md)

## Why it's built this way

- The Orchestrator does no I/O while deciding: commands are serialized against current state, which keeps decisions replayable and testable.
- EventSink commits events, projections, command receipts, and outbox effects in **one** transaction — a crash cannot persist the event without its read model or lose the intent to run an effect.
- Side effects run only after commit (EffectWorker), and their results feed back as new commands; that is why an ack means "intent committed", not "provider work finished".
- Effects tied to a lost provider process are retired on recovery rather than replayed, instead of blindly re-driving possibly-dead sessions.
- Only a bounded replay window of the event log is retained, and retained events must stay decodable across upgrades — projections, not the log, are the source of truth.
- The MCP server is injected into provider sessions and dispatches through the same services, so agents and clients change the same state the same way. Turns working even if MCP is unreachable is covered in [03_providers.md](../internals/03_providers.md).
