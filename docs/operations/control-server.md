# Ocean Control server

Ocean Control manages Ocean accounts, authenticated Tauri updates, the Gemini Live configuration, and encrypted Vault sync. It uses its own SQLite database and a separate administrator sign-in.

## Run locally

Use Node.js 24 and install the workspace with `vp i`. From the repository root in PowerShell, run the following with a unique development admin password.

```powershell
$env:ADMIN_EMAIL = "admin@example.test"
$env:ADMIN_PASSWORD = "replace-with-a-local-admin-password"
$env:CONTROL_MASTER_KEY = node -p "require('node:crypto').randomBytes(32).toString('base64url')"
$env:CONTROL_DATA_DIR = Join-Path (Get-Location) "apps/control/data"
vp run --filter @ocean/control start
```

You can also run `node apps/control/src/main.ts` from the repository root. Open `http://127.0.0.1:4100/admin`. A successful first boot creates the admin account and returns HTTP 200 from `GET /healthz`. After bootstrap, remove `ADMIN_EMAIL` and `ADMIN_PASSWORD` from the service environment. They are used only when the database has no admin. Keep the same master key for every restart.

Without SMTP, verification and password-reset codes are printed to the process log and shown to admins in **Email outbox**. The outbox is in memory and expires entries after 15 minutes. Use dummy accounts in this mode. With SMTP, the server queues email in memory and the Settings panel reports delivery status. A restart can discard queued mail, so request another code if needed.

In **Releases**, upload a Tauri v2 signed updater artifact and its matching `.sig` file. Select **Set latest** to publish that version for its target. A historical published release can be selected again, while clients with equal or newer versions receive no update. **Withdraw** removes the release from the update API and blocks new downloads.

Control verifies each upload's updater signature against `CONTROL_UPDATER_PUBLIC_KEY` before the release becomes visible. Without that key, Control still serves accounts, Vault, and health, but rejects every release upload. Set it to the same public key as `plugins.updater.pubkey` in `apps/tauri/src-tauri/tauri.conf.json`. On an existing instance, audit the current release rows first, as [NTREA.md](../../NTREA.md#before-enabling-uploads-on-an-existing-control) describes.

**Devices** shows each signed-in device’s last heartbeat, including the app version, platform, and IP address observed by Control. Devices that have never reported an address show **Unknown**.

| Environment variable            | Value                                                                                                                                                       |
| ------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `CONTROL_MASTER_KEY`            | Required, 32 random bytes in unpadded base64url. Protect this alongside the database backups.                                                               |
| `ADMIN_EMAIL`, `ADMIN_PASSWORD` | Initial admin credentials. The password requires 12–256 characters.                                                                                         |
| `CONTROL_HOST`, `CONTROL_PORT`  | Bind address and port. Defaults to `127.0.0.1` and `4100`.                                                                                                  |
| `CONTROL_ORIGIN`                | Canonical public origin for admin CSRF checks and download URLs. Defaults to `http://127.0.0.1:<port>`. HTTPS is required outside loopback.                 |
| `CONTROL_DATA_DIR`              | SQLite database and release files. Defaults to `./data` relative to the process working directory.                                                          |
| `CONTROL_CORS_ORIGINS`          | Comma-separated exact web origins. Same-origin and native requests work without this setting.                                                               |
| `CONTROL_UPDATER_PUBLIC_KEY`    | Tauri updater public key, the same as `plugins.updater.pubkey`. Required before any release upload. A malformed value stops startup.                         |
| `CONTROL_TRUST_PROXY`           | Set to `1` only when a trusted proxy sets `X-Forwarded-For` and the service port is private.                                                                |
| `SMTP_URL`, `SMTP_FROM`         | For example, `smtps://username:password@mail.example.com:465` and `Ocean <ocean@example.com>`. Percent-encode URL credentials. `smtp://` requires STARTTLS. |
| `CONTROL_DEV_MAIL`              | Set to `1` to use the development outbox on HTTPS without SMTP. Leave unset on production.                                                                  |

## VPS deployment

Point the domain's DNS record at the VPS and open inbound TCP ports 80 and 443. Put `CONTROL_DOMAIN`, `CONTROL_MASTER_KEY`, `ADMIN_EMAIL`, `ADMIN_PASSWORD`, `SMTP_URL`, `SMTP_FROM`, and any allowed app origins in a protected environment file outside version control. Use the hostname alone for `CONTROL_DOMAIN`.

```sh
docker compose --env-file /secure/control.env -f apps/control/docker-compose.yml up --build -d
```

Caddy provisions TLS and is the only service with published ports. After the first admin sign-in, remove the bootstrap credentials from the environment file and recreate the Control container. Keep one Control instance per data volume. The Docker example keeps database and artifact files in the `control-data` volume and Caddy state in the `caddy-data` and `caddy-config` volumes.

For a consistent backup, stop the Control service, archive the entire `control-data` volume, and then start Control again. Include the SQLite database, any accompanying WAL and SHM files, and all release files. Store the master key separately in protected backup storage. To restore, stop Control, restore the volume and matching master key, then start it. Test recovery on an isolated instance. The Tauri updater signing private key is held by the release builder. Back it up separately.

The Gemini Live key is encrypted at rest and never leaves Control. Signed-in hosts receive a single-use token per Live session from `POST /v1/live-token`, which is rate limited per account. Restrict the key to the Gemini API and set quotas appropriate for your deployment.

## HTTP API

The [shared Schema contracts](../../packages/contracts/src/control.ts) define the request and response fields. POST and PUT requests with a body use `application/json`. Protected routes use `Authorization: Bearer <token>`. User sessions expire after 30 days. Errors use `{"error":"<code>"}`, with HTTP 409 on Vault revision conflicts and HTTP 429 with `Retry-After` on rate limits. Password hashing runs two derivations at a time; a burst waits in a queue of 32 and anything beyond that receives 429. JSON and form bodies must arrive within 10 seconds.

Requests are also rate limited per process, in one-minute windows: 600 per IP, 120 per account for ordinary protected routes, 12 downloads per account, and 4 admin uploads per admin with at most 2 concurrent upload streams. The IP key honors `X-Forwarded-For` only with `CONTROL_TRUST_PROXY=1`. Limits reset per process, so they assume a single Control instance. See [NTREA.md](../../NTREA.md#control-rate-limits).

| Method and route                             | Access | Success                                                                                                                                                    |
| -------------------------------------------- | ------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /v1/auth/signup`                       | Public | 202 with `challengeId` and `expiresAt`. Submit email and the derived auth password.                                                                        |
| `POST /v1/auth/verify`                       | Public | 200 with a session. Submit email, the signup challenge ID, and the six-digit code.                                                                         |
| `POST /v1/auth/login`                        | Public | 200 with a session. Submit email and the derived auth password.                                                                                            |
| `POST /v1/auth/logout`                       | Bearer | 204, revokes the current session.                                                                                                                          |
| `GET /v1/auth/me`                            | Bearer | 200 with account ID, email, and creation date.                                                                                                             |
| `POST /v1/auth/change-password`              | Bearer | 200 with the next Vault state. Submit derived current and new auth passwords plus the current Vault revision and a new wrap, or `null` for an empty Vault. |
| `POST /v1/auth/forgot-password`              | Public | 202 with `challengeId` and `expiresAt`. Submit email. Keep the returned ID for the email-code flow.                                                        |
| `POST /v1/auth/reset-password`               | Public | 204. Submit email, reset challenge ID, code, and the derived new auth password. This erases the synced Vault and revokes all sessions.                     |
| `POST /v1/devices/heartbeat`                 | Bearer | 204. Submit `deviceId`, `os`, `platform`, and `appVersion`.                                                                                                |
| `GET /v1/devices`                            | Bearer | 200 with the account's registered devices and their last heartbeat timestamps.                                                                             |
| `GET /v1/vault`                              | Bearer | 200 with `{version, record}`. A missing record is `null`.                                                                                                  |
| `PUT /v1/vault`                              | Bearer | 200 with the next `{version, record}`. Submit the encrypted record with its expected current `version`.                                                    |
| `GET /v1/config`                             | Bearer | 200 with `{geminiLiveAvailable}`. The key itself is never returned.                                                                                        |
| `POST /v1/live-token`                        | Bearer | 200 with a single-use Gemini Live `{token, expiresAt}`. 429 after 10 tokens per account in 15 minutes; 503 if no key is configured or Google refuses.      |
| `GET /v1/updates/{target}/{current_version}` | Bearer | 200 with Tauri's `version`, `notes`, `pub_date`, `url`, and `signature`, or 204 if no newer release.                                                       |
| `GET /v1/downloads/{id}`                     | Bearer | 200 with the published installer as `application/octet-stream`. Pass the same bearer header on the updater's check and download requests.                  |

### Authentication credentials

The client keeps the user's original passphrase on-device. Lowercase the email and compute the SHA-256 hash of the UTF-8 bytes of `Ocean Control auth v1`, a NUL byte, and the normalized email. Use those 32 bytes as the salt for scrypt with `N=65536, r=8, p=1, dkLen=32` on the UTF-8 passphrase. Send the resulting unpadded base64url string in the app API's password fields. Apply the 12–256 character password policy in the client before creating or changing a password. The server hashes the derived credential again with a random per-password salt. This distinction keeps the authentication credential separate from the Vault's wrapping key. See [Tauri updater documentation](https://v2.tauri.app/plugin/updater/#server-support) for the dynamic manifest format.

### Encrypted Vault format

Generate a random 32-byte Vault key on the client. Use a separate random salt of 16–32 bytes and the record's scrypt or Argon2id parameters to derive a 32-byte wrapping key from the original passphrase. Use AES-256-GCM without additional authenticated data for both encryptions. Generate a fresh random 12-byte nonce for every encryption. Encode all byte fields as unpadded base64url.

- `wrappedKey` contains the wrapping nonce, the encrypted 32-byte Vault key, and its 16-byte GCM tag, in that order.
- `ciphertext` contains the UTF-8 secrets JSON encrypted with the Vault key, followed by its 16-byte GCM tag. `iv` holds the separate payload nonce.
- `salt` and `kdf` describe the wrapping derivation. `version` is the account's revision. Start from the revision returned by `GET /v1/vault`, including after a reset. On HTTP 409, fetch the current state before retrying.

Password change updates the wrapping fields and revokes other sessions in the same transaction. Existing encrypted payload bytes are preserved. A forgotten-password reset increments the revision and deletes the encrypted record. The previous Vault cannot be recovered using the new password.

## Configure an Ocean host

Set `OCEAN_CONTROL_URL` when building the Ocean server. Source development runs also read it from the process environment. The default is `http://127.0.0.1:4100`. Use an HTTPS origin for a non-loopback server. The signed-out account screen also accepts an override under **Advanced**.

The Ocean host holds the Control session and performs Vault encryption locally. Paired clients share the host's account state. On Windows, Ocean protects the stored session and the local copy of the unlocked Vault key with user-scoped DPAPI. Other platforms currently use the host's owner-restricted secret store. Log out before transferring an environment or its data directory to another user.
