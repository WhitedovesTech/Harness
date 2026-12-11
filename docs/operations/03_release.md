# Release Runbook

Unified release workflow: `.github/workflows/release.yml`. Beta is a product label, not a release channel—channels remain `stable` and `nightly` (plus `preview` for maintainer test builds).

## Channels and triggers

- **Desktop app:** The release workflow no longer builds or publishes desktop app artifacts. The Tauri release path below is manual and not yet wired into `release.yml`.
- **Stable (`channel=stable` on `main`, or pushing a `vX.Y.Z` tag):** Manual dispatch promotes the **latest published nightly commit** (not `main` HEAD) using its base version unless overridden. Pushing a `vX.Y.Z` tag ships that exact commit. Finalization commits version bumps to `main` using `RELEASE_APP_ID` / `RELEASE_APP_PRIVATE_KEY`.
- **Nightly (scheduled every 30 min when new commits exist and >=6 h elapsed, or manual `channel=nightly` on `main`):** Publishes a GitHub prerelease, `nightly` npm dist-tag, hosted `nightly` web alias, and marketing site. Does not bump versions on `main`.
  - Pause/resume automatic nightlies: `gh variable set PAUSE_NIGHTLY -b true -R ocean-app/ocean` / `gh variable delete PAUSE_NIGHTLY -R ocean-app/ocean`.
- **Preview (`channel=preview`, any branch—default dispatch channel):** Exercises the build into a **draft** GitHub release and skips npm, web, AUR, and announcements. **Never publish a preview draft or push a test tag**—there is no dry-run tag path (any non-nightly `v*` tag publishes stable). Rebase onto `main` before dispatching `preview`.

## Critical release invariants

- **Server self-update ordering:** Connected servers update to the exact client version by downloading the GitHub Release CLI archive (or `npx t3@<version>`). Keep the release graph order strictly: `release` (CLI archives + `SHA256SUMS`) → `publish_cli` (`t3` npm launcher) → `deploy_web` (hosted channel alias). Never publish clients before the archives and npm launcher exist.
- **Standalone CLI archives & Node pin:** `engines.node` in root `package.json` must stay exact (Node SEA builds reject mismatches). There is no macOS x64 CLI archive (SEA is unsupported there).
- **Hosted web & marketing:** Vercel Git auto-deployments stay disabled (`apps/{web,marketing}/vercel.ts`). Releases build with `--skip-domain` and alias `ocean.invalid` / `latest.ocean.invalid` (stable) or `nightly.ocean.invalid` + marketing (nightly) only after publication.

## Pulling a bad nightly

Delete its release and tag, then move npm's `nightly` dist-tag back with `npm dist-tag add t3@<last-good> nightly`.

## Ocean Connect relay deployment

`.github/workflows/deploy-relay.yml` deploys Alchemy stage `prod` on every push to `main`. See [infra/relay/README.md](../../infra/relay/README.md#deployment-ci) for required variables/secrets. Keep `.env.example` in sync with `production` public identifiers so preview builds work off non-`main` branches. After editing a secret/variable, manually run **Deploy Ocean Connect relay** (with `force` unchecked).

Labeling a same-repo PR `relay:preview` deploys stage `pr-<number>` (cleaned up on unlabel/close).

### Managed tunnel cleanup rollout

`RELAY_TUNNEL_CLEANUP_MODE` and `RELAY_LEGACY_TUNNEL_CLEANUP_MODE` accept `off` (default), `dry-run`, or `enabled` and take effect on the next relay deploy (without `force`). Monitor `relay.managed_endpoint_reaper.sweep` spans in Axiom. To stop cleanup during an incident, set the mode to `off` and redeploy the relay.

## Mobile releases

- **iOS TestFlight / App Store:** Merges to `main` publish compatible OTAs and build TestFlight prereleases (`testflight` profile at `3.0.0`). To cut an App Store build, dispatch **Mobile EAS Production** (`mode=build`, `profile=production`, `platform=ios`, explicit version). Before shipping `3.0.0` to the App Store, advance `build.testflight.env.OCEAN_MOBILE_VERSION` in `apps/mobile/eas.json` to the next unreleased major.
- **Android APK mirror:** `.github/workflows/mobile-android-apk.yml` polls Google Play Alpha hourly and mirrors new Play-signed universal APKs to `android-beta-<build-number>` prereleases (`GOOGLE_PLAY_SERVICE_ACCOUNT_JSON`). Nightlies attach the latest internal-testing APK when available.

## One-time credentials setup

### npm OIDC trusted publishing

Configure `t3` on npm with GitHub Actions Trusted Publishing for `.github/workflows/release.yml` (the workflow publishes only the `t3` launcher tarball via `npm publish --provenance`). Set the publisher's environment to `production`, which `publish_cli` declares.

## Ongoing stable release checklist

1. Verify the latest nightly (`npm view t3@<version> version`, remote server update + DB migration smoke test).
2. Dispatch **Release** on `main` with `channel=stable` (leave `version` blank unless overriding the nightly's base version).
3. Confirm `Resolve release commit` matches the verified nightly, then verify `release` → `publish_cli` → `deploy_web` all succeed.
4. Smoke-test the published artifacts.

## Tauri Windows standalone release

The Tauri shell (`apps/tauri`) builds a self-contained Windows x64 NSIS installer bundling the server, web UI, `skills/`, Windows x64 runtime `node_modules`, and a SHA-256-verified Node.js LTS `node.exe`, plus signed updater artifacts for `tauri-plugin-updater`.

1. Ensure the updater signing private key exists outside the repo at `%USERPROFILE%\.tauri\ocean-updater.key` (its matching public key lives in `apps/tauri/src-tauri/tauri.conf.json`).
2. Run `node apps/tauri/scripts/release.mjs <version>` (optionally pass `--notes "..."` or `--notes-file <path>`). The script bumps versions in `tauri.conf.json`, `Cargo.toml`, and `apps/tauri/package.json`, stages resources without touching `apps/server/dist` or `apps/web/dist`, builds into an isolated `CARGO_TARGET_DIR` (`apps/tauri/.release-target`), and writes the installer, `.sig`, and `latest.json` to `releases/v<version>/`.
3. Upload the installer `.exe`, `.exe.sig`, and `latest.json` from `releases/v<version>/` to the `v<version>` GitHub Release on the public `WhitedovesTech/Release_Harness` repo (source stays in the private `Harness` repo) so installed clients pick it up from `releases/latest/download/latest.json`.

Installed apps check the feed at launch and from the tray or Settings → About, but only install after the user picks "Restart to update". The bundled server runs in a kill-on-close Windows job so a crash or force-quit cannot leave `node.exe` running and block the installer.
