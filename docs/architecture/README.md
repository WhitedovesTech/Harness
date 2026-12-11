# Ocean architecture map

A navigable map of how Ocean fits together. Each diagram has three parts:
a JSON spec (`*.archify.json` — components with grid positions, and relations
between them), a rendered self-contained HTML file (`*.html`), and a short
Markdown companion (`*.md`) with the key files and why it's built this way.

This pack points into the code and the [internal docs](../internals/00_glossary.md);
it does not duplicate them. For rules and rationale, read
[architecture](../internals/01_architecture.md),
[providers](../internals/03_providers.md), and
[connection runtime](../internals/09_connection-runtime.md).

## Viewing the diagrams

Open any `.html` file in a browser. They are fully self-contained (inline
SVG/CSS, no network assets), work offline, and follow your system light/dark
setting.

The JSON specs are the source for each diagram; the HTML files are their
rendered output, committed alongside. Edit the spec and re-render (Archify
style: components + relations → self-contained HTML) rather than editing the
HTML by hand.

## Diagrams

| Diagram                                                                                                                  | Shows                                                                                                                                                            |
| ------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [system-overview.html](./system-overview.html) · [md](./system-overview.md) · [json](./system-overview.archify.json)     | Web, desktop, mobile, Control admin, the shared client runtime, contracts, the server/environment, Ocean Connect, and provider runtimes                          |
| [orchestration.html](./orchestration.html) · [md](./orchestration.md) · [json](./orchestration.archify.json)             | Orchestrator → EventSink → EffectWorker, the projection store, provider sessions, adapters, and the MCP server                                                   |
| [providers.html](./providers.html) · [md](./providers.md) · [json](./providers.archify.json)                             | Each provider adapter and its transport (native app-server/SDK, ACP, CLI RPC, or HTTP) behind one boundary                                                       |
| [client-runtime.html](./client-runtime.html) · [md](./client-runtime.md) · [json](./client-runtime.archify.json)         | The connection runtime shared by web/desktop/mobile: registry, supervisor, RPC session, authorization, subscriptions, atoms                                      |
| [features-2026-12.html](./features-2026-12.html) · [md](./features-2026-12.md) · [json](./features-2026-12.archify.json) | Features landed Dec 2026 and their main files: API provider, subagent limits, Lean/Guided, Notebook, Temp folder, PRs/Issues in Settings, Control admin redesign |

## Spec format

```json
{
  "id": "providers",
  "title": "…",
  "components": [
    {
      "id": "api",
      "label": "API provider",
      "sublabel": "…",
      "tone": "provider",
      "col": 2,
      "row": 3
    }
  ],
  "relations": [{ "from": "api", "to": "runtimes", "label": "HTTP / SSE, no CLI" }]
}
```

`col`/`row` are grid cells (no two components share a cell); `tone` picks a
colour (`client`, `server`, `core`, `provider`, `external`, `feature`,
`admin`); a relation may set `"style": "dashed"` for shared/soft edges.
