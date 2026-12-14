// @effect-diagnostics-next-line nodeBuiltinImport:off -- Observe staged upload files in the HTTP fixture.
import * as NodeFS from "node:fs";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- Keep upload request bodies open during the concurrency test.
import * as NodeHttp from "node:http";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- Independent oracle for password derivation and token hashing.
import * as NodeCrypto from "node:crypto";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- Temporary filesystem fixture for the real HTTP server.
import * as NodeFSP from "node:fs/promises";
import * as NodeNet from "node:net";
import * as NodeOS from "node:os";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- Build paths for the native temporary directory fixture.
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";
import { ControlApi, ControlAuthKdf } from "@ocean/contracts/control";
import * as Schema from "effect/Schema";
import { expect, test, vi } from "vite-plus/test";
import { loadConfig } from "./config.ts";
import { createControlServer } from "./http.ts";

const decodeSession = Schema.decodeUnknownSync(ControlApi.login.output);
const decodeChallenge = Schema.decodeUnknownSync(ControlApi.signup.output);
const decodeLiveToken = Schema.decodeUnknownSync(ControlApi.liveToken.output);

const adminEmail = "admin@example.test";
const adminPassword = "a separate admin password";
const password = NodeCrypto.randomBytes(32).toString("base64url");
const origin = "http://127.0.0.1:4100";
const fixtureDir = new URL("./__fixtures__/update-signature/", import.meta.url);
const fixture = (name: string) => NodeFSP.readFile(new URL(name, fixtureDir), "utf8");

test("rejects malformed configured update keys", () => {
  const env = { CONTROL_MASTER_KEY: NodeCrypto.randomBytes(32).toString("base64url") };
  expect(loadConfig(env).updaterPublicKey).toBeUndefined();
  expect(() => loadConfig({ ...env, CONTROL_UPDATER_PUBLIC_KEY: "invalid" })).toThrow(
    "CONTROL_UPDATER_PUBLIC_KEY",
  );
});

async function start(options?: Parameters<typeof createControlServer>[1]) {
  const directory = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "ocean-control-"));
  try {
    const config = loadConfig({
      CONTROL_DATA_DIR: directory,
      CONTROL_MASTER_KEY: NodeCrypto.randomBytes(32).toString("base64url"),
      CONTROL_CORS_ORIGINS: "https://ocean.example.test",
      CONTROL_UPDATER_PUBLIC_KEY: (await fixture("test.key.pub")).trim(),
      ADMIN_EMAIL: adminEmail,
      ADMIN_PASSWORD: adminPassword,
    });
    const app = await createControlServer(config, options);
    await app.listen(0);
    const address = app.server.address();
    if (!address || typeof address === "string") throw new Error("Expected a TCP server.");
    const request = (path: string, init?: RequestInit) =>
      // @effect-diagnostics-next-line globalFetch:off -- Exercise the listener with a real HTTP connection.
      fetch("http://127.0.0.1:" + address.port + path, { ...init, redirect: "manual" });
    const api = (method: string, path: string, payload?: object, token?: string) =>
      request("/v1" + path, {
        method,
        headers: {
          ...(payload ? { "content-type": "application/json" } : {}),
          ...(token ? { authorization: "Bearer " + token } : {}),
        },
        ...(payload ? { body: JSON.stringify(payload) } : {}),
      });
    const adminLogin = async () => {
      const response = await request("/admin/login", {
        method: "POST",
        headers: { origin },
        body: new URLSearchParams({ email: adminEmail, password: adminPassword }),
      });
      expect(response.status).toBe(303);
      expect(response.headers.get("set-cookie")).toMatch(/HttpOnly; SameSite=Strict/);
      const cookie = response.headers.get("set-cookie")?.split(";")[0] ?? "";
      const read = (path: string) => request("/admin/" + path, { headers: { cookie } });
      const page = await read("users");
      const csrf = (await page.text()).match(/name="csrf" value="([a-f0-9]+)"/)?.[1] ?? "";
      expect(csrf).toHaveLength(64);
      const form = (path: string, fields: Record<string, string>, postOrigin = origin) =>
        request("/admin/" + path, {
          method: "POST",
          headers: { origin: postOrigin, cookie },
          body: new URLSearchParams({ csrf, ...fields }),
        });
      return { form, read, csrf, cookie };
    };
    return {
      directory,
      baseUrl: "http://127.0.0.1:" + address.port,
      request,
      api,
      adminLogin,
      async [Symbol.asyncDispose]() {
        await app.close();
        await NodeFSP.rm(directory, { recursive: true, force: true });
      },
    };
  } catch (error) {
    await NodeFSP.rm(directory, { recursive: true, force: true });
    throw error;
  }
}

type Fixture = Awaited<ReturnType<typeof start>>;
type Admin = Awaited<ReturnType<Fixture["adminLogin"]>>;

async function codeFor(admin: Admin, challengeId: string) {
  const outbox = await (await admin.read("outbox")).text();
  const row = outbox.split("</tr>").find((candidate) => candidate.includes(challengeId));
  const code = row?.match(/<code>(\d{6})<\/code>/)?.[1];
  if (!code) throw new Error("Challenge code missing from outbox.");
  return code;
}

async function signup(app: Fixture, admin: Admin, email: string, authPassword = password) {
  const response = await app.api("POST", "/auth/signup", { email, password: authPassword });
  expect(response.status).toBe(202);
  const { challengeId } = decodeChallenge(await response.json());
  return { email, challengeId, code: await codeFor(admin, challengeId) };
}

async function verify(app: Fixture, input: Awaited<ReturnType<typeof signup>>) {
  const response = await app.api("POST", "/auth/verify", input);
  expect(response.status).toBe(200);
  return decodeSession(await response.json());
}

const bytes = (length: number) => NodeCrypto.randomBytes(length).toString("base64url");
const wrapping = () => ({
  wrappedKey: bytes(60),
  salt: bytes(16),
  kdf: { algorithm: "scrypt", n: 32_768, r: 8, p: 1 },
});
const vault = (version: number) => ({
  ...wrapping(),
  version,
  ciphertext: bytes(56),
  iv: bytes(12),
});

test("signup requires verification and issues revocable sessions with device and sign-in visibility", async () => {
  await using app = await start();
  expect((await app.request("/healthz")).status).toBe(200);
  expect((await app.request("/admin/users")).headers.get("location")).toBe("/admin/login");
  const admin = await app.adminLogin();
  const email = "ocean.user@example.test";
  const salt = NodeCrypto.createHash("sha256")
    .update(ControlAuthKdf.saltPrefix + email)
    .digest();
  const authPassword = NodeCrypto.scryptSync(
    "local integration test passphrase",
    salt,
    ControlAuthKdf.length,
    {
      N: ControlAuthKdf.n,
      r: ControlAuthKdf.r,
      p: ControlAuthKdf.p,
      maxmem: 96 * 1024 * 1024,
    },
  ).toString("base64url");
  const input = await signup(app, admin, email, authPassword);
  expect(await (await admin.read("users")).text()).toContain("Pending verification");
  expect((await app.api("POST", "/auth/login", { email, password: authPassword })).status).toBe(
    401,
  );
  const verified = await verify(app, input);
  expect((await app.api("POST", "/auth/verify", input)).status).toBe(401);
  const login = await app.api("POST", "/auth/login", { email, password: authPassword });
  expect(login.status).toBe(200);
  const { token } = decodeSession(await login.json());
  expect(await (await app.api("GET", "/auth/me", undefined, token)).json()).toMatchObject({
    email,
  });
  expect(
    (
      await app.api(
        "POST",
        "/devices/heartbeat",
        {
          deviceId: "workstation",
          os: "Windows",
          platform: "desktop",
          appVersion: "2.0.0",
        },
        token,
      )
    ).status,
  ).toBe(204);
  expect((await app.api("GET", "/devices")).status).toBe(401);
  expect(await (await app.api("GET", "/devices", undefined, token)).json()).toEqual([
    {
      deviceId: "workstation",
      os: "Windows",
      platform: "desktop",
      appVersion: "2.0.0",
      lastSeen: expect.any(String),
    },
  ]);
  const users = await (await admin.read("users")).text();
  expect(users).toContain("workstation");
  expect(users).toContain("2.0.0");
  expect(await (await admin.read("sign-ins")).text()).toContain("denied");
  expect((await app.api("POST", "/auth/logout", undefined, token)).status).toBe(204);
  expect((await app.api("GET", "/auth/me", undefined, token)).status).toBe(401);
  expect((await admin.form("users", { id: verified.user.id, action: "disable" })).status).toBe(303);
  expect((await app.api("GET", "/auth/me", undefined, verified.token)).status).toBe(401);
  expect((await admin.form("users", { id: verified.user.id, action: "enable" })).status).toBe(303);
  expect((await app.api("POST", "/auth/login", { email, password: authPassword })).status).toBe(
    200,
  );
  expect((await admin.form("users", { id: verified.user.id, action: "delete" })).status).toBe(303);
  expect(await (await admin.read("users")).text()).toContain("No user accounts yet.");
});

test("login failures lock an account, and verification codes have independent attempt limits", async () => {
  await using app = await start();
  const admin = await app.adminLogin();
  const input = await signup(app, admin, "locked@example.test");
  for (const _ of Array.from({ length: 5 })) {
    const wrongCode = input.code === "000000" ? "111111" : "000000";
    expect((await app.api("POST", "/auth/verify", { ...input, code: wrongCode })).status).toBe(401);
  }
  expect((await app.api("POST", "/auth/verify", input)).status).toBe(429);
  const fresh = await signup(app, admin, input.email);
  await verify(app, fresh);
  for (const _ of Array.from({ length: 5 })) {
    expect(
      (await app.api("POST", "/auth/login", { email: input.email, password: bytes(32) })).status,
    ).toBe(401);
  }
  const locked = await app.api("POST", "/auth/login", { email: input.email, password });
  expect(locked.status).toBe(429);
  expect(locked.headers.get("retry-after")).toBe("900");
});

test("vault writes are per-user and concurrent writes, rewraps, and resets preserve revisions", async () => {
  await using app = await start();
  const admin = await app.adminLogin();
  const a = await verify(app, await signup(app, admin, "a@example.test"));
  const b = await verify(app, await signup(app, admin, "b@example.test"));
  const original = vault(0);
  const writes = await Promise.all([
    app.api("PUT", "/vault", original, a.token),
    app.api("PUT", "/vault", original, a.token),
  ]);
  expect(writes.map((response) => response.status).sort()).toEqual([200, 409]);
  expect(await (await app.api("GET", "/vault", undefined, b.token)).json()).toEqual({
    version: 0,
    record: null,
  });
  expect((await app.api("PUT", "/vault", { ...vault(1), userId: a.user.id }, b.token)).status).toBe(
    400,
  );
  expect((await app.api("PUT", "/vault", vault(1), b.token)).status).toBe(409);
  expect((await app.api("PUT", "/vault", vault(0), b.token)).status).toBe(200);
  expect(await (await app.api("GET", "/vault", undefined, a.token)).json()).toEqual({
    version: 1,
    record: { ...original, version: 1 },
  });
  const password2 = bytes(32);
  const wrap = wrapping();
  const rewrapped = await app.api(
    "POST",
    "/auth/change-password",
    {
      currentPassword: password,
      newPassword: password2,
      vault: { version: 1, wrap },
    },
    a.token,
  );
  expect(rewrapped.status).toBe(200);
  expect(await rewrapped.json()).toEqual({
    version: 2,
    record: { ...original, ...wrap, version: 2 },
  });
  expect((await app.api("POST", "/auth/login", { email: a.user.email, password })).status).toBe(
    401,
  );
  const login = await app.api("POST", "/auth/login", { email: a.user.email, password: password2 });
  expect(login.status).toBe(200);
  const secondSession = decodeSession(await login.json());
  const reset = await app.api("POST", "/auth/forgot-password", { email: a.user.email });
  const { challengeId } = decodeChallenge(await reset.json());
  expect(reset.status).toBe(202);
  const password3 = bytes(32);
  expect(
    (
      await app.api("POST", "/auth/reset-password", {
        email: a.user.email,
        challengeId,
        code: await codeFor(admin, challengeId),
        newPassword: password3,
      })
    ).status,
  ).toBe(204);
  expect((await app.api("GET", "/vault", undefined, a.token)).status).toBe(401);
  expect((await app.api("GET", "/vault", undefined, secondSession.token)).status).toBe(401);
  const recovered = decodeSession(
    await (
      await app.api("POST", "/auth/login", { email: a.user.email, password: password3 })
    ).json(),
  );
  expect(await (await app.api("GET", "/vault", undefined, recovered.token)).json()).toEqual({
    version: 3,
    record: null,
  });
  expect((await app.api("PUT", "/vault", vault(2), recovered.token)).status).toBe(409);
  expect((await app.api("GET", "/vault", undefined, b.token)).status).toBe(200);
});

test("Gemini key is encrypted at rest, API CORS is explicit, and cookie writes require CSRF", async () => {
  await using app = await start();
  const admin = await app.adminLogin();
  const user = await verify(app, await signup(app, admin, "config@example.test"));
  expect((await app.api("GET", "/config")).status).toBe(401);
  expect(await (await app.api("GET", "/config", undefined, user.token)).json()).toEqual({
    geminiLiveAvailable: false,
  });
  const key = "example-gemini-key";
  expect(
    (await admin.form("settings", { action: "save", key }, "https://attacker.example.test")).status,
  ).toBe(403);
  expect((await admin.form("settings", { action: "save", key, csrf: "invalid" })).status).toBe(403);
  expect((await admin.form("settings", { action: "save", key })).status).toBe(303);
  expect(await (await app.api("GET", "/config", undefined, user.token)).json()).toEqual({
    geminiLiveAvailable: true,
  });
  using db = new NodeSqlite.DatabaseSync(NodePath.join(app.directory, "control.sqlite"), {
    readOnly: true,
  });
  expect(db.prepare("SELECT value FROM settings").get()?.value).not.toContain(key);
  expect(
    db.prepare("SELECT token_hash FROM sessions WHERE user_id = ?").get(user.user.id)?.token_hash,
  ).toBe(NodeCrypto.createHash("sha256").update(user.token).digest("hex"));
  expect(await (await admin.read("settings")).text()).not.toContain(key);
  expect((await admin.form("settings", { action: "clear" })).status).toBe(303);
  expect(await (await app.api("GET", "/config", undefined, user.token)).json()).toEqual({
    geminiLiveAvailable: false,
  });
  const preflight = (site: string) =>
    app.request("/v1/config", {
      method: "OPTIONS",
      headers: {
        origin: site,
        "access-control-request-method": "GET",
        "access-control-request-headers": "Authorization",
      },
    });
  expect((await preflight("https://attacker.example.test")).status).toBe(403);
  const allowed = await preflight("https://ocean.example.test");
  expect(allowed.status).toBe(204);
  expect(allowed.headers.get("access-control-allow-origin")).toBe("https://ocean.example.test");
  expect(allowed.headers.get("access-control-allow-credentials")).toBeNull();
});

test("Gemini Live tokens are minted per request, rate limited, and never expose the operator key", async () => {
  await using app = await start();
  const admin = await app.adminLogin();
  const user = await verify(app, await signup(app, admin, "live@example.test"));
  const failing = await verify(app, await signup(app, admin, "live-failure@example.test"));
  const key = "example-operator-gemini-key";
  expect((await app.api("POST", "/live-token")).status).toBe(401);
  expect((await app.api("POST", "/live-token", undefined, failing.token)).status).toBe(503);
  expect((await admin.form("settings", { action: "save", key })).status).toBe(303);

  const originalFetch = globalThis.fetch;
  const googleCalls: Array<{ url: string; apiKey: string | null; body: unknown }> = [];
  let googleStatus = 200;
  const google = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = String(input);
    if (!url.startsWith("https://generativelanguage.googleapis.com/")) {
      // @effect-diagnostics-next-line globalFetch:off -- Only the local listener reaches this; Google is intercepted above.
      return originalFetch(input, init);
    }
    googleCalls.push({
      url,
      apiKey: new Headers(init?.headers).get("x-goog-api-key"),
      body: JSON.parse(String(init?.body)),
    });
    if (googleStatus !== 200) return new Response("upstream detail", { status: googleStatus });
    return Response.json({ name: "auth_tokens/minted-" + googleCalls.length });
  });
  try {
    const first = await app.api("POST", "/live-token", undefined, user.token);
    expect(first.status).toBe(200);
    const issued = decodeLiveToken(await first.json());
    expect(Object.keys(issued).sort()).toEqual(["expiresAt", "token"]);
    expect(issued.token).toBe("auth_tokens/minted-1");
    expect(issued.expiresAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(googleCalls).toEqual([
      {
        url: "https://generativelanguage.googleapis.com/v1beta/auth_tokens",
        apiKey: key,
        body: expect.objectContaining({
          uses: 1,
          bidiGenerateContentSetup: { model: "models/gemini-transcribe-live-1" },
        }),
      },
    ]);

    for (let index = 1; index < 10; index++) {
      expect((await app.api("POST", "/live-token", undefined, user.token)).status).toBe(200);
    }
    const limited = await app.api("POST", "/live-token", undefined, user.token);
    expect(limited.status).toBe(429);
    expect(await limited.json()).toEqual({ error: "rate_limited" });

    googleStatus = 500;
    const upstreamFailure = await app.api("POST", "/live-token", undefined, failing.token);
    expect(upstreamFailure.status).toBe(503);
    const failureBody = await upstreamFailure.text();
    expect(JSON.parse(failureBody)).toEqual({ error: "unavailable" });
    expect(failureBody).not.toContain(key);
    expect(JSON.stringify(issued)).not.toContain(key);
  } finally {
    google.mockRestore();
  }
});

test("Tauri manifests and installer downloads require a user session and a published target", async () => {
  await using app = await start();
  const admin = await app.adminLogin();
  const { token } = await verify(app, await signup(app, admin, "update@example.test"));
  const check = "/updates/windows-x86_64/";
  expect((await app.api("GET", check + "1.0.0")).status).toBe(401);
  expect(
    (await app.request("/v1" + check + "1.0.0", { headers: { cookie: admin.cookie } })).status,
  ).toBe(401);
  expect((await app.api("GET", check + "1.0.0", undefined, token)).status).toBe(204);
  const signature = (await fixture("artifact.bin.sig")).trim();
  const binary = await fixture("artifact.bin");
  const upload = (body = binary) =>
    app.request("/admin/releases/upload", {
      method: "POST",
      headers: {
        origin,
        cookie: admin.cookie,
        "content-type": "application/octet-stream",
        "x-control-csrf": admin.csrf,
        "x-control-release": Buffer.from(
          JSON.stringify({
            target: "windows-x86_64",
            version: "9.9.9",
            notes: "Release notes",
            filename: "artifact.bin",
            signature,
          }),
        ).toString("base64"),
      },
      body,
    });
  const rejected = await upload("modified artifact");
  expect(rejected.status).toBe(400);
  expect(await rejected.json()).toEqual({
    error: "bad_request",
    message: "The update signature is not valid for this release.",
  });
  expect(await NodeFSP.readdir(NodePath.join(app.directory, "releases"))).toEqual([]);
  using db = new NodeSqlite.DatabaseSync(NodePath.join(app.directory, "control.sqlite"));
  expect(db.prepare("SELECT count(*) AS n FROM releases").get()?.n).toBe(0);
  expect((await upload()).status).toBe(201);
  expect((await upload()).status).toBe(409);
  const page = await (await admin.read("releases")).text();
  const id = page.match(/name="id" value="([a-f0-9-]+)"/)?.[1] ?? NodeCrypto.randomUUID();
  expect((await app.api("GET", "/downloads/" + id, undefined, token)).status).toBe(404);
  expect((await admin.form("releases/publish", { id })).status).toBe(303);
  expect((await app.api("GET", check + "9.9.9%2Bbuild.2", undefined, token)).status).toBe(204);
  expect((await app.api("GET", "/updates/darwin-aarch64/1.0.0", undefined, token)).status).toBe(
    204,
  );
  const update = await app.api("GET", check + "9.9.9-rc.1", undefined, token);
  expect(update.status).toBe(200);
  const manifest = await update.json();
  expect(manifest).toEqual({
    version: "9.9.9",
    notes: "Release notes",
    signature,
    pub_date: expect.stringMatching(/T.*Z$/),
    url: origin + "/v1/downloads/" + id,
  });
  expect((await app.api("GET", "/downloads/" + id)).status).toBe(401);
  const file = await app.api("GET", "/downloads/" + id, undefined, token);
  expect(file.headers.get("content-type")).toBe("application/octet-stream");
  expect(await file.text()).toBe(binary);
  const storedFile = NodePath.join(app.directory, "releases", id);
  const stored = () =>
    NodeFSP.access(storedFile).then(
      () => true,
      () => false,
    );
  expect(await stored()).toBe(true);
  expect((await admin.form("releases/withdraw", { id })).status).toBe(303);
  expect((await app.api("GET", check + "1.0.0", undefined, token)).status).toBe(204);
  expect((await app.api("GET", "/downloads/" + id, undefined, token)).status).toBe(404);
  expect(await stored()).toBe(false);
  // The file is gone, so the withdrawn row cannot be made latest again and offers no actions.
  expect((await admin.form("releases/publish", { id })).status).toBe(409);
  const withdrawnPage = await (await admin.read("releases")).text();
  expect(withdrawnPage).toContain("Withdrawn");
  expect(withdrawnPage).not.toContain('action="/admin/releases/publish"');
  expect(withdrawnPage).not.toContain('action="/admin/releases/withdraw"');
});

test("a fresh Control database records release withdrawal", async () => {
  await using app = await start();
  using db = new NodeSqlite.DatabaseSync(NodePath.join(app.directory, "control.sqlite"));
  expect(db.prepare("PRAGMA user_version").get()?.user_version).toBe(3);
  expect(
    db
      .prepare("PRAGMA table_info(releases)")
      .all()
      .map((column) => column.name),
  ).toContain("withdrawn_at");
});

test("a client that stalls its request body is cut off", async () => {
  await using app = await start({ bodyTimeoutMs: 200 });
  const port = Number(new URL(app.baseUrl).port);
  const outcome = await new Promise<string>((resolve) => {
    const socket = NodeNet.connect(port, "127.0.0.1", () => {
      socket.write(
        [
          "POST /v1/auth/login HTTP/1.1",
          "host: localhost",
          "content-type: application/json",
          "content-length: 60",
          "",
          "{",
        ].join("\r\n"),
      );
    });
    let received = "";
    socket.on("data", (chunk) => (received += chunk.toString()));
    socket.on("close", () => resolve(received || "closed"));
  });
  // Without the deadline the connection stays open and this test times out instead.
  expect(outcome).toBeTypeOf("string");
});

test("unclaimed signups expire, and release ids and filenames cannot reach other files", async () => {
  let now = 0;
  await using app = await start({ clock: () => now });
  const admin = await app.adminLogin();
  await signup(app, admin, "squatter@example.test");
  using db = new NodeSqlite.DatabaseSync(NodePath.join(app.directory, "control.sqlite"));
  const count = () => db.prepare("SELECT count(*) AS n FROM users").get()?.n;
  expect(count()).toBe(1);
  db.exec(
    "UPDATE users SET created_at = created_at - 172800000; UPDATE challenges SET expires_at = 1",
  );
  await signup(app, admin, "next@example.test");
  expect(db.prepare("SELECT email FROM users").all()).toEqual([{ email: "next@example.test" }]);

  const { token } = await verify(app, await signup(app, admin, "paths@example.test"));
  for (const id of ["..%2F..%2Fcontrol.sqlite", "%2e%2e%2fcontrol.sqlite", "..%5Ccontrol.sqlite"]) {
    const response = await app.api("GET", "/downloads/" + id, undefined, token);
    expect([400, 404], id).toContain(response.status);
  }
  const upload = async (filename: string) =>
    app.request("/admin/releases/upload", {
      method: "POST",
      headers: {
        origin,
        cookie: admin.cookie,
        "content-type": "application/octet-stream",
        "x-control-csrf": admin.csrf,
        "x-control-release": Buffer.from(
          JSON.stringify({
            target: "windows-x86_64",
            version: "9.9.9",
            notes: "",
            filename,
            signature: (await fixture("artifact.bin.sig")).trim(),
          }),
        ).toString("base64"),
      },
      body: await fixture("artifact.bin"),
    });
  const filenames = ["../../control.sqlite", "..\\evil.exe", "a/b.exe", '"quoted.exe', ".hidden"];
  for (const [index, filename] of filenames.entries()) {
    if (index === 4) now += 60_000;
    expect((await upload(filename)).status, filename).toBe(400);
  }
  expect((await upload("artifact.bin")).status).toBe(201);
});

test("admin devices page shows recorded heartbeats bounded, escaped, and without tokens", async () => {
  await using app = await start();
  expect((await app.request("/admin/devices")).headers.get("location")).toBe("/admin/login");
  expect((await app.request("/admin/logs")).headers.get("location")).toBe("/admin/login");
  const admin = await app.adminLogin();
  const emptyDevices = await (await admin.read("devices")).text();
  expect(emptyDevices).toContain("No devices have reported yet.");
  expect(emptyDevices).not.toContain("Coming soon.");

  const verified = await verify(app, await signup(app, admin, "devices@example.test"));
  // Device fields are client-supplied, so the admin page must render them as text, not markup.
  expect(
    (
      await app.request("/v1/devices/heartbeat", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: "Bearer " + verified.token,
          "x-forwarded-for": "203.0.113.42",
        },
        body: JSON.stringify({
          deviceId: "audit-host",
          os: "Windows <b>11</b>",
          platform: "desktop",
          appVersion: "3.1.0",
        }),
      })
    ).status,
  ).toBe(204);
  {
    using db = new NodeSqlite.DatabaseSync(NodePath.join(app.directory, "control.sqlite"));
    db.prepare(
      "INSERT INTO devices(user_id,device_id,os,platform,app_version,last_seen) VALUES(?,?,?,?,?,?)",
    ).run(
      verified.user.id,
      "stale-host",
      "Linux",
      "desktop",
      "1.0.0",
      // Fixed in the past, well beyond the 90-day heartbeat pruning window.
      1_600_000_000_000,
    );
  }

  const devicesPage = await (await admin.read("devices")).text();
  expect(devicesPage).toContain("devices@example.test");
  expect(devicesPage).toContain("audit-host");
  expect(devicesPage).toContain("Windows &lt;b&gt;11&lt;/b&gt;");
  expect(devicesPage).not.toContain("<b>11</b>");
  expect(devicesPage).toContain("3.1.0");
  expect(devicesPage).toContain("<td>127.0.0.1</td>");
  expect(devicesPage).not.toContain("203.0.113.42");
  expect(devicesPage).toContain("stale-host");
  expect(devicesPage).toContain("<td>Unknown</td>");
  expect(devicesPage).toContain("Not seen for 90+ days");
  expect(devicesPage).not.toContain(verified.token);
  expect(devicesPage).not.toContain("Coming soon.");

  const logsPage = await (await admin.read("logs")).text();
  expect(logsPage).toContain("Sign-in audit");
  expect(logsPage).toContain("does not store application or server logs");
  expect(logsPage).toContain("10,000 most recent audit");
  expect(logsPage).toContain("devices@example.test");
  expect(logsPage).toContain("verified");
  expect(logsPage).toContain("success");
  expect(logsPage).not.toContain(verified.token);
  expect(logsPage).not.toContain("Coming soon.");
});

test("admin devices page paginates at 50 rows with a stable order", async () => {
  await using app = await start();
  const admin = await app.adminLogin();
  const verified = await verify(app, await signup(app, admin, "paged@example.test"));
  // One shared timestamp, so page order is decided by the device_id tiebreak.
  const seen = 1_700_000_000_000;
  {
    using db = new NodeSqlite.DatabaseSync(NodePath.join(app.directory, "control.sqlite"));
    const insert = db.prepare(
      "INSERT INTO devices(user_id,device_id,os,platform,app_version,last_seen) VALUES(?,?,?,?,?,?)",
    );
    db.exec("BEGIN");
    try {
      for (const index of Array.from({ length: 55 }, (_, n) => n)) {
        insert.run(
          verified.user.id,
          "device-" + String(index).padStart(2, "0"),
          "Windows",
          "desktop",
          "1.0.0",
          seen,
        );
      }
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }

  const firstPage = await (await admin.read("devices")).text();
  expect(firstPage).toContain("device-00");
  expect(firstPage).not.toContain("device-50");
  expect(firstPage).toContain('href="?page=1"');

  const secondPage = await (await admin.read("devices?page=1")).text();
  expect(secondPage).toContain("device-50");
  expect(secondPage).toContain("device-54");
  expect(secondPage).not.toContain("device-00");
  expect(secondPage).toContain('href="?page=0"');
});

test("admin navigation links resolve for an authenticated admin", async () => {
  await using app = await start();
  const admin = await app.adminLogin();
  const html = await (await admin.read("overview")).text();
  for (const group of ["Accounts", "Distribution", "Operations"]) expect(html).toContain(group);
  for (const path of [
    "overview",
    "users",
    "sign-ins",
    "devices",
    "releases",
    "settings",
    "outbox",
    "logs",
  ]) {
    expect(html).toContain(`href="/admin/${path}"`);
    expect((await admin.read(path)).status).toBe(200);
  }
});

test("limits accounts and downloads independently and resets windows", async () => {
  let now = 0;
  await using app = await start({ clock: () => now });
  const admin = await app.adminLogin();
  const a = await verify(app, await signup(app, admin, "limit-a@example.test"));
  const b = await verify(app, await signup(app, admin, "limit-b@example.test"));
  for (let i = 0; i < 120; i++)
    expect((await app.api("GET", "/auth/me", undefined, a.token)).status).toBe(200);
  const limited = await app.api("GET", "/auth/me", undefined, a.token);
  expect(limited.status).toBe(429);
  expect(limited.headers.get("retry-after")).toBe("60");
  expect((await app.api("GET", "/auth/me", undefined, b.token)).status).toBe(200);
  for (let i = 0; i < 12; i++)
    expect(
      (await app.api("GET", "/downloads/00000000-0000-4000-8000-000000000000", undefined, a.token))
        .status,
    ).not.toBe(429);
  expect(
    (await app.api("GET", "/downloads/00000000-0000-4000-8000-000000000000", undefined, a.token))
      .status,
  ).toBe(429);
  now = 60_000;
  expect((await app.api("GET", "/auth/me", undefined, a.token)).status).toBe(200);
});

test("limits IP requests without trusting forwarded headers", async () => {
  await using app = await start();
  for (let batch = 0; batch < 600; batch += 50) {
    const responses = await Promise.all(
      Array.from({ length: 50 }, (_, i) =>
        app.request("/v1/unknown", {
          headers: { "x-forwarded-for": `192.0.2.${(batch + i) % 255}` },
        }),
      ),
    );
    for (const response of responses) expect(response.status).toBe(404);
  }
  const response = await app.request("/v1/unknown", {
    headers: { "x-forwarded-for": "198.51.100.1" },
  });
  expect(response.status).toBe(429);
  expect(response.headers.get("retry-after")).toBeTruthy();
  expect((await app.request("/healthz")).status).toBe(200);
});

test("upload slots are released after a failed streaming upload", async () => {
  let now = 0;
  await using app = await start({ clock: () => now });
  const admin = await app.adminLogin();
  const binary = await fixture("artifact.bin");
  const signature = (await fixture("artifact.bin.sig")).trim();
  const headers = {
    origin,
    cookie: admin.cookie,
    "content-type": "application/octet-stream",
    "content-length": String(Buffer.byteLength(binary)),
    "x-control-csrf": admin.csrf,
    "x-control-release": Buffer.from(
      JSON.stringify({
        target: "windows-x86_64",
        version: "9.9.9",
        notes: "Release notes",
        filename: "artifact.bin",
        signature,
      }),
    ).toString("base64"),
  };
  const held: NodeHttp.ClientRequest[] = [];
  const startUpload = async () => {
    const staged = new Promise<void>((resolve, reject) => {
      const watcher = NodeFS.watch(NodePath.join(app.directory, "releases"), (event) => {
        if (event === "rename") {
          watcher.close();
          resolve();
        }
      });
      watcher.on("error", reject);
    });
    const request = NodeHttp.request(app.baseUrl + "/admin/releases/upload", {
      method: "POST",
      headers,
    });
    held.push(request);
    const response = new Promise<NodeHttp.IncomingMessage>((resolve, reject) => {
      request.once("response", resolve);
      request.once("error", reject);
    });
    void response.catch(() => undefined);
    request.write("x");
    await staged;
    return { request, response };
  };
  try {
    const first = await startUpload();
    await startUpload();
    const third = await app.request("/admin/releases/upload", {
      method: "POST",
      headers,
      body: binary,
    });
    expect(third.status).toBe(429);
    expect(third.headers.get("retry-after")).toBeTruthy();
    first.request.end(binary.slice(1));
    expect((await first.response).statusCode).toBe(400);
    now += 60_000;
    const next = await app.request("/admin/releases/upload", {
      method: "POST",
      headers,
      body: binary,
    });
    expect(next.status).toBe(201);
  } finally {
    for (const request of held) request.destroy();
  }
});
