# Release Runbook

This fork does not include the upstream release workflow, so there is no automated nightly,
stable, AUR, or mobile release lane. Releases are built and published by hand. The app version
lives in `apps/server`, `apps/web`, `packages/contracts`, `apps/tauri/package.json`, and the Tauri
`Cargo.toml` and `tauri.conf.json`, and those values must agree.

## Tauri Windows standalone release

The Tauri shell (`apps/tauri`) builds a self-contained Windows x64 NSIS installer bundling the server, web UI, `skills/`, Windows x64 runtime `node_modules`, and a SHA-256-verified Node.js LTS `node.exe`, plus signed updater artifacts for `tauri-plugin-updater`.

1. Ensure the updater signing private key exists outside the repo at `%USERPROFILE%\.tauri\ocean-updater.key` (its matching public key lives in `apps/tauri/src-tauri/tauri.conf.json`). The same key signs the startup manifest, so a key change is a [key rotation](../../NTREA.md#key-rotation).
2. Run `node apps/tauri/scripts/release.mjs <version>` (optionally pass `--notes "..."` or `--notes-file <path>`). The script bumps versions in `tauri.conf.json`, `Cargo.toml`, and `apps/tauri/package.json`, and stages resources without touching `apps/server/dist` or `apps/web/dist`. Staging builds with `OCEAN_TAURI_RELEASE=1`, which produces no source maps, and fails if any `.map` file or `sourceMappingURL` directive remains. It then writes `server/integrity.json` and signs it with `cargo tauri signer sign`, producing `server/integrity.json.sig`. Finally it builds into an isolated `CARGO_TARGET_DIR` (`apps/tauri/.release-target`) and writes the installer, `.sig`, and `latest.json` to `releases/v<version>/`.
3. `--skip-stage` is not supported: it throws. Every release restages and re-signs, because the manifest must match the staged files.
4. Upload the installer `.exe`, `.exe.sig`, and `latest.json` from `releases/v<version>/` to the `v<version>` GitHub Release on the public `WhitedovesTech/Release_Harness` repo (source stays in the private `Harness` repo) so installed clients pick it up from `releases/latest/download/latest.json`.

Installed apps check the feed at launch and from the tray or Settings → About, but only install after the user picks "Restart to update". The bundled server runs in a kill-on-close Windows job so a crash or force-quit cannot leave `node.exe` running and block the installer.

Installed apps refuse to start a server whose bundled files do not match the signed manifest. See [NTREA.md](../../NTREA.md) before changing the staging, signing, or startup checks.

## Ocean Connect relay

The relay deployment workflows are not part of this fork. Deploy the shared Alchemy `prod` stage
from a machine holding the production credentials; personal non-production stages can use any
stage name other than `prod`. See [infra/relay/README.md](../../infra/relay/README.md#deployment).
