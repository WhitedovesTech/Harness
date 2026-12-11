# Client connection runtime (shared by web, desktop, mobile)

Open [client-runtime.html](./client-runtime.html) ·
spec: [client-runtime.archify.json](./client-runtime.archify.json)

Shows the single connection owner per environment: who retries, who holds
credentials, how subscriptions survive reconnects, and how mutations become
guarded RPC commands backed by atoms.

## Key files

- Registry (per-environment scope): [packages/client-runtime/src/connection/registry.ts](../../packages/client-runtime/src/connection/registry.ts)
- Supervisor (sole retry owner): [packages/client-runtime/src/connection/supervisor.ts](../../packages/client-runtime/src/connection/supervisor.ts)
- Endpoint resolution / session driver: [resolver.ts](../../packages/client-runtime/src/connection/resolver.ts), [driver.ts](../../packages/client-runtime/src/connection/driver.ts)
- HTTP authorization: [packages/client-runtime/src/authorization/service.ts](../../packages/client-runtime/src/authorization/service.ts)
- Thread/shell subscription state: [packages/client-runtime/src/state/threads.ts](../../packages/client-runtime/src/state/threads.ts), [shell.ts](../../packages/client-runtime/src/state/shell.ts)
- RPC command + atom helpers: [packages/client-runtime/src/state/runtime.ts](../../packages/client-runtime/src/state/runtime.ts) (`createEnvironmentRpcCommand`, `permissionAtom`)
- Platform entry points: [apps/web/src/AppRoot.tsx](../../apps/web/src/AppRoot.tsx), [apps/mobile/src/App.tsx](../../apps/mobile/src/App.tsx)
- Prose: [09_connection-runtime.md](../internals/09_connection-runtime.md), [05_remote.md](../internals/05_remote.md)

## Why it's built this way

- One transport retry owner (the supervisor) prevents competing reconnect loops across web/desktop/mobile; endpoint resolution and session opening are single attempts, with jittered, capped backoff for transient failures.
- Foregrounding, network changes, and explicit retries probe the established session instead of blindly reconnecting — OS "offline" reports are often wrong.
- The registry is scoped by environment: involuntary disconnects keep registrations and cached projections, explicit removal clears credentials, caches, and drafts.
- HTTP authorization is decoupled from socket lifetime: sockets authenticate at upgrade and renew in place; a failed HTTP refresh never tears down a healthy socket.
- Transport health and data freshness are separate states — cached projections stay readable offline but never imply a live connection, and shell snapshots are intentionally partial, so a missing row never proves a thread is deleted.
- Reconnection never auto-replays mutations; retry and idempotency belong to each operation, guarded by the command helpers and `permissionAtom` (the server stays authoritative).
