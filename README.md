<p align="center">
  <a href="https://github.com/WhitedovesTech/Harness">
    <img src="./assets/prod/ocean-web-icon-512x512.png" width="88" height="88" alt="Ocean logo" />
  </a>
</p>

<h1 align="center">Ocean</h1>

<p align="center">
  <strong>A native Tauri v2 + Rust workspace and control plane for multi-agent AI coding harnesses.</strong>
</p>

<p align="center">
  <a href="https://github.com/WhitedovesTech/Harness/releases/tag/v0.1-alpha">
    <img src="https://img.shields.io/badge/release-v0.1%20(Alpha)-09090b?style=flat-square" alt="Release v0.1 (Alpha)" />
  </a>
  <img src="https://img.shields.io/badge/platform-Windows%20x64-18181b?style=flat-square" alt="Platform Windows x64" />
  <img src="https://img.shields.io/badge/shell-Tauri%20v2%20%C2%B7%20Rust-18181b?style=flat-square" alt="Tauri v2 + Rust" />
  <a href="./LICENSE">
    <img src="https://img.shields.io/badge/license-MIT-27272a?style=flat-square" alt="MIT License" />
  </a>
</p>

<p align="center">
  <a href="https://github.com/WhitedovesTech/Harness/releases/tag/v0.1-alpha"><strong>Download v0.1 (Alpha)</strong></a> ·
  <a href="./releases/v0.1-alpha"><strong>Direct .exe Folder</strong></a> ·
  <a href="#features">Features</a> ·
  <a href="#install-v01-alpha">Install</a> ·
  <a href="#build-from-source">Build from Source</a> ·
  <a href="./docs/README.md">Docs</a>
</p>

<p align="center">
  <img src="./docs/assets/workspace-hero.png" width="100%" alt="Ocean workspace UI" />
</p>

---

## About

**Ocean (`v0.1 (Alpha)`)** runs your local AI coding harnesses behind one fast, monochrome-first desktop workspace. Instead of reselling API tokens or locking you into a single vendor, Ocean drives the agents and subscriptions you already have — **Claude Code**, **Codex**, **Google Antigravity**, **Cursor**, **OpenCode**, **Grok Build**, **Kiro**, **Pi**, **Muse Code**, and any **[ACP](./docs/user/providers-acp.md)** agent — inside a unified desktop shell built with **Tauri v2 (Rust)**, **TypeScript**, and **Effect**.

<table>
  <tr>
    <td width="50%" align="center">
      <img src="./docs/assets/splash-preview.png" width="100%" alt="Ocean 60fps monochrome startup splash" />
      <br />
      <sub><b>60fps GPU-composited monochrome startup splash</b></sub>
    </td>
    <td width="50%" align="center">
      <img src="./docs/assets/settings-providers.png" width="100%" alt="Ocean settings and agent configuration" />
      <br />
      <sub><b>Unified workspace, voice, browser & provider settings</b></sub>
    </td>
  </tr>
</table>

---

## Features

- **Multi-Agent Control Plane & Normal-Usage Subagent Guardrails:** Run Claude Code, Codex, Antigravity, OpenCode, Cursor, Grok Build, Kiro, Pi, Muse Code, or ACP agents using your existing subscriptions or API keys. Built-in `DelegationGuard` enforces depth caps, active concurrency limits, human-paced dispatch staggering, and circular-loop blocking across cross-model `delegate_task` and `ocean_*` MCP tools.
- **Cross-Provider & Cross-Subscription Context Handoff:** Switch models mid-thread or hand work across providers/accounts automatically via Ocean's context handoff pipeline (`ContextHandoffService` + shared workspace on disk).
- **1-Look Usage Dashboard, Model Picker & Settings Quota Strips:** Live **5h** and **Weekly** `% left` bars with even-pace indicators, reset countdowns, and local token/cost cards in the Usage tab, a compact quota strip inside the Model Picker + sidebar health dots, a Subscription vs API pacing card in Settings → Providers, and 60fps `scaleX` progress bars.
- **Chrome-Like Side Browser + Visual DOM & Area Marking:** Browse arbitrary `http(s)` websites and local dev servers with persistent Chrome profiles, full agent control (`preview_*` MCP tools), screenshot capture, and an interactive **Area / Element / Draw** overlay that inspects live DOM selectors & React components and attaches annotated crops directly to your prompt.
- **Headless Rust Browser (`Obscura`) & Unified CLI Sync:** Automatically syncs MCP servers (`~/.ocean/mcp.json`) and skills (`~/.ocean/skills`) across **Codex**, **Claude Code**, **Antigravity**, and **OpenCode**.
- **Voice Dictation (`Gemini 3.5 Transcribe Live`):** Low-latency cloud speech-to-text dictation right in the composer.
- **Built-In PTY Terminal & Git Worktrees:** Integrated `node-pty` terminal, per-thread Git worktrees, inline diff review, commit/push, and pull-request workflows.
- **Native Tauri v2 + Rust Desktop Shell:** Lightweight `ocean.exe` (~8 MB) and NSIS installer (~2 MB) with external OAuth browser handling and a 60fps monochrome startup splash.

---

## Install (`v0.1 (Alpha)`)

### Option 1: Prebuilt Windows Binaries (`.exe`)

Download from **[GitHub Releases (`v0.1-alpha`)](https://github.com/WhitedovesTech/Harness/releases/tag/v0.1-alpha)** or directly from [`./releases/v0.1-alpha`](./releases/v0.1-alpha):

| Artifact | Purpose |
| --- | --- |
| [`Ocean_0.1.0_x64-setup.exe`](./releases/v0.1-alpha/Ocean_0.1.0_x64-setup.exe) | Windows x64 NSIS installer |
| [`ocean.exe`](./releases/v0.1-alpha/ocean.exe) | Portable Tauri v2 + Rust desktop binary |

> **Alpha Prerequisite:** `ocean.exe` spawns the local Ocean Node server (`apps/server/dist/bin.mjs`), so **Node.js 24+** must be installed on `PATH`. If launching outside a built source checkout, set `OCEAN_SERVER_ENTRY` to the path of your built `bin.mjs`.

### Sign In to an Agent

Ocean drives at least one installed agent CLI on your machine, such as:
- **Claude Code:** `claude auth login`
- **Codex CLI:** `codex login`
- **Antigravity / OpenCode / ACP:** Configure via CLI or **Settings → Providers** inside Ocean.

See [Provider setup](./docs/user/install.md#providers) for full details.

---

## Build from Source

Prerequisites: **Node.js 24+**, **Corepack / pnpm**, and **Rust + Cargo** (with `tauri-cli` and NSIS for installer bundling).

```powershell
# 1. Install workspace dependencies
corepack pnpm install

# 2. Build the web app and local server bundle (apps/server/dist/bin.mjs)
corepack pnpm exec vp run --filter ocean build

# 3. Compile the Tauri v2 Rust binary & Windows NSIS installer
cd apps/tauri/src-tauri
cargo tauri build --bundles nsis
```

Outputs:
- Portable binary: `apps/tauri/src-tauri/target/release/ocean.exe`
- Windows installer: `apps/tauri/src-tauri/target/release/bundle/nsis/Ocean_0.1.0_x64-setup.exe`

---

## Architecture Overview

| Directory | Role |
| --- | --- |
| `apps/tauri` | Native **Tauri v2 (Rust)** desktop shell, system browser OAuth handoff, and 60fps splash |
| `apps/web` | React + Vite workspace UI, side browser annotation overlay, PTY terminal, and token UI |
| `apps/server` | Effect-based local orchestration server, `ServerBrowser`, `OceanCliSync`, and provider adapters |
| `packages/*` | Shared contracts, client runtime, provider drivers, and source-control integrations |

---

## Documentation

- [All Docs](./docs/README.md)
- [Install & First Run](./docs/user/install.md)
- [Remote Access](./docs/user/remote-access.md)
- [Permission Modes](./docs/user/permission-modes.md)
- [Source Control](./docs/user/source-control.md)
- [FAQ](./docs/user/faq.md)

---

## License

Licensed under the [MIT License](./LICENSE).
