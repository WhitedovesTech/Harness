# NTREA

NTREA is Ocean's small set of release-safety and anti-tampering controls for the desktop app and Control.
It is standard hardening only: no packers, no obfuscators, no anti-debugging. Source and release logs stay readable.
Code marked `// NTREA: <reason>` belongs to one of the controls below; read this file before changing it.

Keep these checks in place; they protect release safety.

## Protected files

### NTREA-only files: do not edit unless the task is about NTREA

- [apps/tauri/src-tauri/src/integrity.rs](apps/tauri/src-tauri/src/integrity.rs)
- [apps/tauri/dist-splash/startup.js](apps/tauri/dist-splash/startup.js)
- [apps/tauri/scripts/minisign.mjs](apps/tauri/scripts/minisign.mjs)
- [apps/control/src/updateSignature.ts](apps/control/src/updateSignature.ts)
- [apps/control/src/rateLimit.ts](apps/control/src/rateLimit.ts)
- [apps/tauri/src-tauri/tauri.conf.json](apps/tauri/src-tauri/tauri.conf.json)
- [apps/tauri/src-tauri/capabilities/default.json](apps/tauri/src-tauri/capabilities/default.json)

### Shared files with NTREA blocks

Other code in these files may change, but never alter, weaken, move around or delete a block marked `// NTREA:` (or the setting it names) unless the task is about NTREA.

- [apps/tauri/src-tauri/src/lib.rs](apps/tauri/src-tauri/src/lib.rs)
- [apps/tauri/src-tauri/src/server.rs](apps/tauri/src-tauri/src/server.rs)
- [apps/server/src/http.ts](apps/server/src/http.ts)
- [apps/server/src/cli/config.ts](apps/server/src/cli/config.ts)
- [apps/server/src/account/Account.ts](apps/server/src/account/Account.ts)
- [apps/server/src/speech/CloudSpeech.ts](apps/server/src/speech/CloudSpeech.ts)
- [apps/server/vite.config.ts](apps/server/vite.config.ts)
- [apps/web/vite.config.ts](apps/web/vite.config.ts)
- [packages/contracts/src/control.ts](packages/contracts/src/control.ts)
- [packages/contracts/src/server.ts](packages/contracts/src/server.ts)
- [apps/control/src/Releases.ts](apps/control/src/Releases.ts)
- [apps/control/src/config.ts](apps/control/src/config.ts)
- [apps/control/src/http.ts](apps/control/src/http.ts)
- [apps/control/src/Settings.ts](apps/control/src/Settings.ts)
- [apps/control/src/Auth.ts](apps/control/src/Auth.ts)
- [apps/control/docker-compose.yml](apps/control/docker-compose.yml)
- [apps/tauri/scripts/stage-server.mjs](apps/tauri/scripts/stage-server.mjs)
- [apps/tauri/scripts/release.mjs](apps/tauri/scripts/release.mjs)

Find every marked spot with `git grep -n "NTREA:"`. Each section lists owning files, why the control exists, what it covers, and how to verify it.

## Desktop renderer boundary (Tauri)

**Owning files:** [lib.rs](apps/tauri/src-tauri/src/lib.rs), [server.rs](apps/tauri/src-tauri/src/server.rs), [tauri.conf.json](apps/tauri/src-tauri/tauri.conf.json), [capabilities/default.json](apps/tauri/src-tauri/capabilities/default.json), [dist-splash/startup.js](apps/tauri/dist-splash/startup.js), [http.ts](apps/server/src/http.ts) (managed SPA headers).

**Why:** The webview is a browser that can show remote and preview content. Native IPC must reach only the managed local server, and only after that server proves it is the process the shell launched.

**What it covers:**

- **Runtime IPC grants.** Static capability files grant only startup commands to `main`. After the child passes readiness, `lib.rs` adds two capabilities bound to `http://127.0.0.1:{port}/*`: `managed-main` for `main` and `managed-popout` for `popout-*`. Pop-outs get only set-always-on-top and close.
- **Readiness proof.** `server.rs` sends a random challenge to `/.well-known/ocean/desktop-readiness` and checks an HMAC-SHA256 over `ocean-desktop-readiness:<challenge>` keyed by a per-launch secret (`OCEAN_TAURI_READINESS_SECRET`). The pairing URL printed on stdout is trusted only after that check passes.
- **One port per process.** Tauri grants are additive and cannot be removed, so retries reuse the first granted port. If that port cannot bind, startup asks the user to quit and reopen.
- **No public global.** `withGlobalTauri` is `false`. The splash calls the internals object through its own bundled `startup.js`.
- **Splash CSP.** `app.security.csp` in `tauri.conf.json` applies to the embedded splash only. It allows no inline script.
- **Managed SPA CSP.** The server sends a separate policy only when the managed-desktop marker is set, a dev URL is absent, and a bundled client exists. Other SPA modes keep `frame-ancestors 'none'` and `X-Frame-Options: DENY`.
- **Origin guards.** `authorize_window` accepts commands only from the exact splash or managed origin.

**How to verify:**

- `cd apps/tauri/src-tauri && cargo test --locked`. Covers readiness proofs and origin separation in `server.rs`, and update policy in `lib.rs`.
- `vp test run apps/server/src/http.test.ts`. Covers the managed CSP on the root and SPA fallback, and the ordinary frame headers without the marker.
- In a built app, walk splash, main window caption, pop-out, and restart. Confirm a harmless IPC call is denied outside the managed origin.

## Updates

**Owning files:** [lib.rs](apps/tauri/src-tauri/src/lib.rs) (`update_transport_allowed`, `update_request`, `windows_updates_disabled`), [tauri.conf.json](apps/tauri/src-tauri/tauri.conf.json) (`plugins.updater`).

**Why:** An update is code that runs with the user's privileges. It must come over HTTPS and must be signed, and administrators must be able to turn it off.

**What it covers:**

- Release builds fetch Control update checks over HTTPS only. Plain HTTP to loopback is allowed only in debug builds (`cfg!(debug_assertions)`).
- `plugins.updater.dangerousInsecureTransportProtocol` stays `false`.
- The updater verifies each artifact's signature with the public key in `plugins.updater.pubkey`.
- A Windows administrator policy disables update checks. Set `DisableUpdates` to `1` (DWORD) under `SOFTWARE\Policies\Ocean` in either `HKLM` or `HKCU`.

**How to verify:**

- `cargo test --locked` in `apps/tauri/src-tauri`. Covers `update_transport_policy` and `administrator_update_policy_disables_updates_from_either_hive`.
- Release check: a debug build accepts a loopback HTTP Control; a release build rejects HTTP with "Control updates require HTTPS outside debug builds".

## Release stripping

**Owning files:** [stage-server.mjs](apps/tauri/scripts/stage-server.mjs), [release.mjs](apps/tauri/scripts/release.mjs), [server vite.config.ts](apps/server/vite.config.ts), [web vite.config.ts](apps/web/vite.config.ts), [cli/config.ts](apps/server/src/cli/config.ts), [server.rs](apps/tauri/src-tauri/src/server.rs).

**Why:** Source maps and development switches make a shipped build easier to read and easier to redirect. Release output should contain neither.

**What it covers:**

- Shipping builds set `OCEAN_TAURI_RELEASE=1`. Both Vite configs then produce no source maps.
- `stage-server.mjs` fails a release when any `.map` file remains, or when a `.js`, `.mjs`, `.cjs` or `.css` file in the staged server output has a `sourceMappingURL` directive at a line start or on its last non-empty line.
- The managed shipping child removes `VITE_DEV_SERVER_URL`, `OCEAN_DEV_AUTH_TOKEN`, `NODE_OPTIONS`, and `NODE_PATH`, and sets `OCEAN_TAURI_SHIPPING=1`.
- The server refuses a development URL when it runs as a shipping build.
- Not covered by this control: the Cargo release profile (`strip`, `lto`) and ordinary panic unwinding and crash logs. Keep those as they are.

**How to verify:**

- Build a release with `node apps/tauri/scripts/release.mjs <version>`. The stage check runs as part of it.
- Search the staged `apps/tauri/src-tauri/resources` tree for `*.map` files. The staging run is the only place this is checked.
- Confirm that the dev runner (`run-tauri.mjs`) still starts without a signed manifest.

## Startup integrity

**Owning files:** [integrity.rs](apps/tauri/src-tauri/src/integrity.rs), [lib.rs](apps/tauri/src-tauri/src/lib.rs) (`verify_startup_integrity`, `spawn_server_async`), [server.rs](apps/tauri/src-tauri/src/server.rs) (`ManagedServer::start`), [stage-server.mjs](apps/tauri/scripts/stage-server.mjs) (manifest), [release.mjs](apps/tauri/scripts/release.mjs) (signing).

**Why:** A changed server bundle or Node binary should not start. The check runs before Node starts, so nothing from a modified install executes.

**What it covers:**

- Staging writes `server/integrity.json` with SHA-256 digests for every regular file under `server/dist` and for `node/node.exe`. Paths are relative and sorted. Links and case collisions are rejected.
- `release.mjs` signs the manifest with `cargo tauri signer sign`, producing `server/integrity.json.sig`. The shell verifies it with the updater public key compiled into `tauri.conf.json`. The manifest key is `--manifest-key-file` (default `--key-file`), and the build stops before `cargo tauri build` if its key ID differs from that embedded pubkey.
- At startup the shell checks the manifest signature, the exact app version, the exact covered file set, and every digest. It does this before any Node process starts.
- Release launches use only the bundled Node binary and entry. Debug builds keep the development resolution path.
- On failure the splash shows **This installation was modified; please reinstall**. Only a diagnostic category and the resource-relative path are logged.
- Retry runs the full verification again while holding the startup lock.
- Not covered: `server/node_modules` (see Known limits).

**How to verify:**

- `cargo test --locked` in `apps/tauri/src-tauri`. `verifies_signed_contents_and_rejects_tampering` in `integrity.rs` covers a valid manifest and tampered content.
- Manual: copy an installed package, change one file under `server/dist`, launch it, and confirm the reinstall message and that no `node.exe` child starts.

## Control: release upload verification

**Owning files:** [updateSignature.ts](apps/control/src/updateSignature.ts), [Releases.ts](apps/control/src/Releases.ts), [config.ts](apps/control/src/config.ts), [http.ts](apps/control/src/http.ts) (upload route), [docker-compose.yml](apps/control/docker-compose.yml).

**Why:** Control hands updates to every installed client. An upload must carry a valid updater signature before the release becomes visible.

**What it covers:**

- `CONTROL_UPDATER_PUBLIC_KEY` is validated at startup. A malformed key stops the service.
- With no key configured, Control still serves accounts, Vault, and health, but rejects every release upload.
- Each upload is verified before its database row is inserted. The check covers the minisign-format `.sig` (BLAKE2b-512 of the artifact, plus the trusted comment), the `file` and `version` fields, and the expected key.
- Any signature failure returns the same generic `bad_request`. Filesystem failures return `internal_error`. Unpublished files are removed on failure or cancellation.
- Authentication, CSRF, and the 512 MiB request cap run before the body is read.

**How to verify:**

- `vp test run apps/control/src/updateSignature.test.ts apps/control/src/http.test.ts`. The fixtures use throwaway keys.
- `vp run --filter @ocean/control typecheck`.

## Control: rate limits

**Owning files:** [rateLimit.ts](apps/control/src/rateLimit.ts), [http.ts](apps/control/src/http.ts) (`gate` calls), [config.ts](apps/control/src/config.ts) (`CONTROL_TRUST_PROXY`).

**Why:** Control's expensive paths (downloads, uploads, password work) must not be usable as a flood. The durable authentication budgets still apply on top.

**What it covers** (fixed one-minute windows, per process):

- Every API and admin request from one IP: 600 per minute. Checked before dispatch and before body reads.
- Ordinary protected routes per account: 120 per minute.
- Downloads per account: 12 per minute.
- Admin uploads per admin: 4 per minute, plus at most 2 concurrent upload streams. Slots are released on every exit path.
- Over-limit responses are `rate_limited` (HTTP 429) with `Retry-After` from the current window.
- The IP key honors `X-Forwarded-For` only when `CONTROL_TRUST_PROXY=1`, which is correct only behind the private Caddy path.

**How to verify:**

- `vp test run apps/control/src/rateLimit.test.ts apps/control/src/http.test.ts`. The tests cover per-account limits, a shared IP, untrusted proxy headers, window rollover, and upload-slot release.

## Control: Gemini Live tokens

**Owning files:** [Settings.ts](apps/control/src/Settings.ts), [Auth.ts](apps/control/src/Auth.ts) (`limitLiveToken`), [control.ts](packages/contracts/src/control.ts) (`liveToken` route), [Account.ts](apps/server/src/account/Account.ts), [CloudSpeech.ts](apps/server/src/speech/CloudSpeech.ts).

**Why:** The operator's Gemini key must never reach a client, where any user could copy it.

**What it covers:**

- The key is stored encrypted in Control and is never returned by `GET /v1/config`.
- A signed-in host calls `POST /v1/live-token` for each Live connection. It receives a single-use token that expires after five minutes. The limit is 10 tokens per account in 15 minutes.
- The host opens each Live connection with its own token. The key stays in Control.
- The URL that carries a token is kept out of logs and errors.

**How to verify:**

- `vp test run apps/control/src/http.test.ts`, test "Gemini Live tokens are minted per request, rate limited, and never expose the operator key".

## Secrets kept off the client

- **Gemini key:** see [Control: Gemini Live tokens](#control-gemini-live-tokens).
- **MCP server environment values.** The `OceanMcpServer` contract exposes only `envKeys`, so values such as tokens stay on the host ([server.ts](packages/contracts/src/server.ts)). Do not add a value field to that contract or to any list response.

## JSON settings that cannot hold comments

These settings are not marked with `NTREA:` because JSON has no comments. Each must keep the value listed here.

| File                                                                        | Setting                                              | Must stay as                                                                                                                                            |
| --------------------------------------------------------------------------- | ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [tauri.conf.json](apps/tauri/src-tauri/tauri.conf.json)                     | `app.withGlobalTauri`                                | `false`                                                                                                                                                 |
| [tauri.conf.json](apps/tauri/src-tauri/tauri.conf.json)                     | `app.security.csp`                                   | The splash policy: `script-src 'self'` and no inline script. Changing it needs a splash test.                                                           |
| [tauri.conf.json](apps/tauri/src-tauri/tauri.conf.json)                     | `bundle.createUpdaterArtifacts`                      | `true`, so every release gets a signed updater artifact                                                                                                 |
| [tauri.conf.json](apps/tauri/src-tauri/tauri.conf.json)                     | `plugins.updater.dangerousInsecureTransportProtocol` | `false`                                                                                                                                                 |
| [tauri.conf.json](apps/tauri/src-tauri/tauri.conf.json)                     | `plugins.updater.pubkey`                             | The current updater public key. Part of [key rotation](#key-rotation).                                                                                  |
| [capabilities/default.json](apps/tauri/src-tauri/capabilities/default.json) | `permissions`, `windows`                             | Startup commands and the devtools deny for `main` only. No `remote` entries and no app commands for remote origins; those come from the runtime grants. |
| [docker-compose.yml](apps/control/docker-compose.yml)                       | `CONTROL_UPDATER_PUBLIC_KEY`                         | Same key as `plugins.updater.pubkey`                                                                                                                    |
| [docker-compose.yml](apps/control/docker-compose.yml)                       | `CONTROL_TRUST_PROXY`                                | `"1"` only behind the private Caddy service                                                                                                             |

## Known limits

Stated plainly; these are not met by the controls above.

- **The installer and the native shell are unsigned by the OS.** Someone who replaces the whole shell can also replace the key it trusts. The integrity check protects the server and Node files against changes relative to the shell that was installed.
- **`server/node_modules` is outside the integrity check.** It contains executable code. Adding it means hashing it at every startup and measuring the cost first.
- **A local OS account can race verification and launch.** The check is not a lock against the same user.
- **Rate limits are per process** and assume a single Control instance. IP identity depends on `CONTROL_TRUST_PROXY` being set only behind a trusted proxy.

## Key rotation

The updater key lives in three places:

1. The release builder's private key (outside the repo, at `%USERPROFILE%\.tauri\ocean-updater.key`).
2. Control's `CONTROL_UPDATER_PUBLIC_KEY`.
3. Installed clients' `plugins.updater.pubkey` in `tauri.conf.json`.

An installed client trusts only the key it was built with, so rotation runs in this order:

1. Ship a client release signed with the **old** key whose `tauri.conf.json` embeds the **new** public key. Build it with `node apps/tauri/scripts/release.mjs <version> --key-file <old key> --manifest-key-file <new key>`. Updater artifacts use the old key, so old clients accept the download. The manifest uses the new key, so the installed app verifies it against its embedded pubkey. The build refuses a manifest key whose ID does not match the pubkey in `tauri.conf.json`. Keep the old private key until step 2 is done.
2. Once that release is available to clients, set Control's `CONTROL_UPDATER_PUBLIC_KEY` to the new key. Sign later releases with the new private key.

Switching Control first would make old clients reject every new update.

## Before enabling uploads on an existing Control

Rows published before upload verification were never checked against the key. Before setting `CONTROL_UPDATER_PUBLIC_KEY` on an existing instance:

1. Copy the database and the release files into an isolated directory. Do not run the audit against live state.
2. For each active or still-publishable row, verify its stored `signature` against its artifact file with the same key, using `verifyUpdateSignature` from [updateSignature.ts](apps/control/src/updateSignature.ts).
3. Withdraw or replace any row that fails through the normal admin flow.

Historical rows that were valid when published stay valid; only the new upload policy is strict.
