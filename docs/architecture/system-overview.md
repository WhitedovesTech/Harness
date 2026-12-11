# System overview

Open [system-overview.html](./system-overview.html) ·
spec: [system-overview.archify.json](./system-overview.archify.json)

Shows the surfaces (web, desktop, mobile, Control admin), the shared client
runtime and contracts they consume, the environment server, the Ocean
Connect relay/tunnel, and the provider runtimes only the server reaches.

## Key files

- Server (an _environment_): [apps/server/src/orchestration-v2/Orchestrator.ts](../../apps/server/src/orchestration-v2/Orchestrator.ts), [apps/server/src/provider/builtInDrivers.ts](../../apps/server/src/provider/builtInDrivers.ts)
- Shared client runtime: [packages/client-runtime/src/connection/registry.ts](../../packages/client-runtime/src/connection/registry.ts)
- Wire boundary: [packages/contracts/src/index.ts](../../packages/contracts/src/index.ts)
- Ocean Connect link: [apps/server/src/cloud/CloudLink.ts](../../apps/server/src/cloud/CloudLink.ts)
- Desktop shell (also hosts a server): [apps/tauri/src-tauri/src/lib.rs](../../apps/tauri/src-tauri/src/lib.rs)
- Mobile shell: [apps/mobile/src/App.tsx](../../apps/mobile/src/App.tsx)
- Control admin app: [apps/control/src/main.ts](../../apps/control/src/main.ts)
- Prose: [01_architecture.md](../internals/01_architecture.md), [06_t3-connect.md](../internals/06_t3-connect.md), [00_glossary.md](../internals/00_glossary.md)

## Why it's built this way

- Execution stays in the environment that owns the workspace: the server owns provider processes, terminals, Git, checkpoints, durable state, and project files — a remote client never substitutes its own filesystem or credentials.
- One shared connection owner (`packages/client-runtime`) across web, desktop, and mobile, so reconnect and multi-environment behaviour cannot diverge; clients supply only platform services and UI.
- Contracts are the typed boundary between independently versioned clients and servers, so each side can upgrade on its own.
- The Connect relay is control-plane only (links, bootstrap credentials, tunnel allocations); data goes directly to the tunnel hostname, and the relay never sees session tokens.
- The desktop app bundles a server but its renderer follows the same client boundary as web — one model to reason about, not two.
- Settings ownership follows the same split: client preferences live in the client, environment/project settings live on their owning server, and an unavailable target never silently falls back to another environment.
