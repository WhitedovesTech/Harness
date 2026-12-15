// @effect-diagnostics-next-line nodeBuiltinImport:off -- Real HTTP fixture for Account integration tests.
import * as NodeHttp from "node:http";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- Generate valid 32-byte Control session tokens.
import * as NodeCrypto from "node:crypto";
import * as NodePlatformCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { it } from "@effect/vitest";
import {
  ACCOUNT_PATH,
  ACCOUNT_SIGN_IN_PATH,
  DESKTOP_UPDATE_ACCESS_PATH,
} from "@ocean/contracts/account";
import type { ControlVaultRecord } from "@ocean/contracts/control";
import * as HostProcess from "@ocean/shared/HostProcess";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type * as NetAddress from "effect/net/NetAddress";
import { HttpRouter, HttpServer, HttpServerRequest, HttpServerResponse } from "effect/http";
import { expect, vi } from "vite-plus/test";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import * as Account from "./Account.ts";

const UPDATE_SECRET = "a".repeat(64);
vi.hoisted(() => {
  process.env.OCEAN_TAURI_UPDATE_SECRET = "a".repeat(64);
});

const AccountHttp = await import("./http.ts");

interface FakeControlUser {
  id: string;
  email: string;
  createdAt: string;
  password: string;
  vaultVersion: number;
  vaultRecord: typeof ControlVaultRecord.Type | null;
  devices: Array<{
    deviceId: string;
    os: string;
    platform: "web" | "desktop" | "ios" | "android";
    appVersion: string;
    lastSeen: string;
  }>;
}

function startControlMock() {
  const users = new Map<string, FakeControlUser>();
  const sessions = new Map<string, FakeControlUser>();
  const pendingSignups = new Map<
    string,
    { email: string; password: string; code: string; challengeId: string }
  >();
  let geminiConfigured = true;
  let liveTokens = 0;
  const nextToken = () => NodeCrypto.randomBytes(32).toString("base64url");

  const server = NodeHttp.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.from(chunk));
    const bodyText = Buffer.concat(chunks).toString("utf8");
    const json = bodyText.length > 0 ? JSON.parse(bodyText) : undefined;
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const token = /^Bearer (.+)$/.exec(req.headers.authorization ?? "")?.[1];
    const send = (status: number, payload?: unknown) => {
      res.statusCode = status;
      if (payload !== undefined) {
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify(payload));
      } else {
        res.end();
      }
    };

    if (req.method === "POST" && url.pathname === "/v1/auth/signup") {
      const challengeId = "11111111-1111-4111-8111-111111111111";
      pendingSignups.set(challengeId, {
        email: json.email,
        password: json.password,
        code: "123456",
        challengeId,
      });
      return send(202, { challengeId, expiresAt: "2030-01-01T00:00:00.000Z" });
    }
    if (req.method === "POST" && url.pathname === "/v1/auth/verify") {
      const pending = pendingSignups.get(json.challengeId);
      if (!pending || pending.email !== json.email || pending.code !== json.code) {
        return send(401, { error: "unauthorized" });
      }
      pendingSignups.delete(json.challengeId);
      const user: FakeControlUser = {
        id: "22222222-2222-4222-8222-222222222222",
        email: pending.email,
        createdAt: "2026-01-01T00:00:00.000Z",
        password: pending.password,
        vaultVersion: 0,
        vaultRecord: null,
        devices: [],
      };
      users.set(user.email, user);
      const sessionToken = nextToken();
      sessions.set(sessionToken, user);
      return send(200, {
        token: sessionToken,
        expiresAt: "2030-01-01T00:00:00.000Z",
        user: { id: user.id, email: user.email, createdAt: user.createdAt },
      });
    }
    if (req.method === "POST" && url.pathname === "/v1/auth/login") {
      const user = users.get(json.email);
      if (!user || user.password !== json.password) {
        return send(401, { error: "unauthorized" });
      }
      const sessionToken = nextToken();
      sessions.set(sessionToken, user);
      return send(200, {
        token: sessionToken,
        expiresAt: "2030-01-01T00:00:00.000Z",
        user: { id: user.id, email: user.email, createdAt: user.createdAt },
      });
    }

    const user = token ? sessions.get(token) : undefined;
    if (!user) return send(401, { error: "unauthorized" });

    if (req.method === "POST" && url.pathname === "/v1/auth/logout") {
      sessions.delete(token!);
      return send(204);
    }
    if (req.method === "POST" && url.pathname === "/v1/auth/change-password") {
      if (user.password !== json.currentPassword) return send(401, { error: "unauthorized" });
      if (json.vault.version !== user.vaultVersion) return send(409, { error: "vault_conflict" });
      user.password = json.newPassword;
      user.vaultVersion += 1;
      if (user.vaultRecord && json.vault.wrap) {
        user.vaultRecord = {
          ...user.vaultRecord,
          ...json.vault.wrap,
          version: user.vaultVersion,
        };
      }
      for (const [otherToken, owner] of sessions) {
        if (owner === user && otherToken !== token) sessions.delete(otherToken);
      }
      return send(200, { version: user.vaultVersion, record: user.vaultRecord });
    }
    if (req.method === "POST" && url.pathname === "/v1/devices/heartbeat") {
      const existing = user.devices.findIndex((d) => d.deviceId === json.deviceId);
      const entry = { ...json, lastSeen: "2026-01-01T00:00:00.000Z" };
      if (existing >= 0) user.devices[existing] = entry;
      else user.devices.push(entry);
      return send(204);
    }
    if (req.method === "GET" && url.pathname === "/v1/devices") {
      return send(200, user.devices);
    }
    if (req.method === "GET" && url.pathname === "/v1/vault") {
      return send(200, { version: user.vaultVersion, record: user.vaultRecord });
    }
    if (req.method === "PUT" && url.pathname === "/v1/vault") {
      if (json.version !== user.vaultVersion) return send(409, { error: "vault_conflict" });
      user.vaultVersion += 1;
      user.vaultRecord = { ...json, version: user.vaultVersion };
      return send(200, { version: user.vaultVersion, record: user.vaultRecord });
    }
    if (req.method === "GET" && url.pathname === "/v1/config") {
      return send(200, { geminiLiveAvailable: geminiConfigured });
    }
    if (req.method === "POST" && url.pathname === "/v1/live-token") {
      if (!geminiConfigured) return send(503, { error: "unavailable" });
      liveTokens += 1;
      return send(200, {
        token: `auth_tokens/account-${liveTokens}`,
        expiresAt: "2030-01-01T00:00:00.000Z",
      });
    }
    return send(404, { error: "not_found" });
  });

  return new Promise<{
    url: string;
    users: Map<string, FakeControlUser>;
    activeSessionCount: () => number;
    setGeminiKey: (key: string | null) => void;
    close: () => Promise<void>;
  }>((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const address = server.address() as { port: number };
      resolve({
        url: `http://127.0.0.1:${address.port}`,
        users,
        activeSessionCount: () => sessions.size,
        setGeminiKey: (next) => {
          geminiConfigured = next !== null;
        },
        close: () =>
          new Promise<void>((done) => {
            server.close(() => done());
          }),
      });
    });
  });
}

const makeTestLayer = (controlUrl: string) => {
  const secretStoreLayer = ServerSecretStore.layer.pipe(
    Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "ocean-account-test-" })),
    Layer.provide(Layer.mergeAll(NodeServices.layer, NodePlatformCrypto.layer)),
  );
  return Account.layer.pipe(
    Layer.provideMerge(secretStoreLayer),
    Layer.provideMerge(
      ServerConfig.layerTest(process.cwd(), {
        prefix: "ocean-account-test-",
      }),
    ),
    Layer.provideMerge(Layer.succeed(HostProcess.Platform, "linux")),
    Layer.provideMerge(NodeServices.layer),
    Layer.tap((ctx) =>
      Effect.gen(function* () {
        const account = yield* Effect.service(Account.Account).pipe(
          Effect.provide(Layer.succeedContext(ctx)),
        );
        yield* account.perform({ _tag: "setAddress", address: controlUrl }, true);
      }),
    ),
  );
};

it.live(
  "serves the workspace signed out, syncs E2E vault across password change, and re-locks the vault on logout",
  () =>
    Effect.gen(function* () {
      const control = yield* Effect.promise(() => startControlMock());
      yield* Effect.addFinalizer(() => Effect.promise(() => control.close()));

      const streamEntered = yield* Deferred.make<void>();
      const streamGate = yield* Deferred.make<void>();

      const routes = Layer.mergeAll(
        HttpRouter.add(
          "POST",
          ACCOUNT_PATH,
          Effect.gen(function* () {
            const account = yield* Account.Account;
            const request = yield* HttpServerRequest.HttpServerRequest;
            const payload = yield* request.json;
            const result = yield* account
              .perform(payload as never, true)
              .pipe(Effect.catch(Effect.succeed));
            return HttpServerResponse.jsonUnsafe(result);
          }),
        ),
        AccountHttp.layerDesktopUpdates,
        AccountHttp.layerSignInState,
        HttpRouter.add("GET", "/api/auth/session", HttpServerResponse.jsonUnsafe({ ok: true })),
        HttpRouter.add("GET", "/api/projects", HttpServerResponse.jsonUnsafe({ projects: [] })),
        HttpRouter.add("GET", "/ws", HttpServerResponse.text("ws-ok")),
        HttpRouter.add("GET", "/ws/voice", HttpServerResponse.text("voice-ok")),
        HttpRouter.add("POST", "/mcp", HttpServerResponse.text("mcp-ok")),
        HttpRouter.add(
          "GET",
          "/api/long-poll",
          Effect.gen(function* () {
            yield* Deferred.succeed(streamEntered, undefined);
            yield* Deferred.await(streamGate);
            return HttpServerResponse.text("completed");
          }),
        ),
      );

      const accountLayer = makeTestLayer(control.url);
      yield* Layer.build(
        HttpRouter.serve(routes, { disableLogger: true, disableListenLog: true }).pipe(
          Layer.provideMerge(accountLayer),
        ),
      );

      const server = yield* HttpServer.HttpServer;
      const address = server.address as NetAddress.InetAddress;
      const baseUrl = `http://127.0.0.1:${address.port}`;
      const fetchLocal = (path: string, init?: RequestInit) =>
        // @effect-diagnostics-next-line globalFetch:off -- Exercise the local HTTP gate in tests.
        fetch(`${baseUrl}${path}`, init);
      const callAccount = async (action: Record<string, unknown>) => {
        const response = await fetchLocal(ACCOUNT_PATH, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(action),
        });
        expect(response.status).toBe(200);
        return (await response.json()) as Record<string, unknown>;
      };

      const password = "correct-horse-battery-staple";
      const nextPassword = "updated-passphrase-for-vault";

      yield* Effect.promise(async () => {
        // Before sign-in: the workspace is served (its boundary is the environment
        // session, exercised elsewhere), sign-in is never required, and cloud-only
        // account operations still refuse a signed-out caller.
        expect((await fetchLocal("/api/auth/session")).status).toBe(200);
        const requiredBefore = await fetchLocal(ACCOUNT_SIGN_IN_PATH);
        expect(requiredBefore.status).toBe(200);
        expect(await requiredBefore.json()).toEqual({ required: false });
        for (const [method, path] of [
          ["GET", "/api/projects"],
          ["GET", "/ws"],
          ["GET", "/ws/voice"],
          ["POST", "/mcp"],
        ] as const) {
          const res = await fetchLocal(path, { method });
          expect(res.status).toBe(200);
        }
        expect(await callAccount({ _tag: "vaultList" })).toEqual({
          _tag: "AccountError",
          code: "unauthorized",
        });
        expect(await callAccount({ _tag: "devices" })).toEqual({
          _tag: "AccountError",
          code: "unauthorized",
        });
        expect(
          (
            await fetchLocal(DESKTOP_UPDATE_ACCESS_PATH, {
              method: "POST",
              headers: { "x-ocean-update-secret": UPDATE_SECRET },
            })
          ).status,
        ).toBe(204);
        expect(
          (
            await fetchLocal(DESKTOP_UPDATE_ACCESS_PATH, {
              method: "POST",
              headers: { "x-ocean-update-secret": "b".repeat(64) },
            })
          ).status,
        ).toBe(404);
        // A presented secret of another length is a plain mismatch, never a 500.
        expect(
          (
            await fetchLocal(DESKTOP_UPDATE_ACCESS_PATH, {
              method: "POST",
              headers: { "x-ocean-update-secret": "a".repeat(32) },
            })
          ).status,
        ).toBe(404);

        // Sign up + verify signs in and populates Gemini key + device heartbeat.
        const signup = await callAccount({
          _tag: "signup",
          email: "Alice@Example.Test",
          password,
        });
        expect(signup._tag).toBe("challenge");
        const verify = await callAccount({
          _tag: "verify",
          email: "Alice@Example.Test",
          challengeId: signup.challengeId,
          code: "123456",
          password,
        });
        expect(verify._tag).toBe("done");

        const status = await callAccount({ _tag: "status" });
        expect(status).toMatchObject({
          _tag: "status",
          profile: { email: "alice@example.test" },
          geminiLiveAvailable: true,
          canManage: true,
        });
        expect((await fetchLocal("/api/projects")).status).toBe(200);
        expect((await fetchLocal("/ws")).status).toBe(200);
        expect((await fetchLocal("/ws/voice")).status).toBe(200);
        expect((await fetchLocal("/mcp", { method: "POST" })).status).toBe(200);
        expect(await (await fetchLocal(ACCOUNT_SIGN_IN_PATH)).json()).toEqual({ required: false });

        const updateAccessRes = await fetchLocal(DESKTOP_UPDATE_ACCESS_PATH, {
          method: "POST",
          headers: { "x-ocean-update-secret": UPDATE_SECRET },
        });
        expect(updateAccessRes.status).toBe(200);
        expect(await updateAccessRes.json()).toEqual({
          address: control.url,
          token: expect.any(String),
        });

        // E2E Vault secret stays encrypted on Control and survives password change.
        const vaultSet = await callAccount({
          _tag: "vaultSet",
          name: "KAGGLE_KEY",
          value: "super-secret-value",
        });
        expect(vaultSet._tag).toBe("vault");
        expect(vaultSet.entries).toEqual([
          {
            name: "KAGGLE_KEY",
            createdAt: expect.any(String),
            updatedAt: expect.any(String),
          },
        ]);
        const controlUser = control.users.get("alice@example.test")!;
        expect(JSON.stringify(controlUser.vaultRecord)).not.toContain("super-secret-value");
        expect(controlUser.vaultRecord?.version).toBe(2);

        const devices = await callAccount({ _tag: "devices" });
        expect(devices._tag).toBe("devices");
        expect((devices.devices as Array<unknown>).length).toBeGreaterThanOrEqual(1);

        expect(
          await callAccount({
            _tag: "changePassword",
            currentPassword: password,
            newPassword: nextPassword,
          }),
        ).toEqual({ _tag: "done" });
      });

      // Start an in-flight workspace request, then log out: sign-out no longer
      // terminates it, and the workspace keeps being served afterwards.
      const inflight = fetchLocal("/api/long-poll");
      yield* Deferred.await(streamEntered);

      yield* Effect.promise(async () => {
        expect(await callAccount({ _tag: "logout" })).toEqual({ _tag: "done" });
        expect(control.activeSessionCount()).toBe(0);

        // Signed out again: workspace still served, sign-in still not required,
        // the Vault refuses this caller, a wrong password cannot unlock it, and
        // the new password can.
        expect((await fetchLocal("/api/projects")).status).toBe(200);
        expect(await (await fetchLocal(ACCOUNT_SIGN_IN_PATH)).json()).toEqual({ required: false });
        expect(await callAccount({ _tag: "vaultList" })).toEqual({
          _tag: "AccountError",
          code: "unauthorized",
        });
        expect(
          await callAccount({
            _tag: "login",
            email: "alice@example.test",
            password,
          }),
        ).toEqual({ _tag: "AccountError", code: "unauthorized" });
        expect(
          await callAccount({
            _tag: "login",
            email: "alice@example.test",
            password: nextPassword,
          }),
        ).toEqual({ _tag: "done" });
        const vaultAfterRelogin = await callAccount({ _tag: "vaultList" });
        expect(vaultAfterRelogin).toMatchObject({
          _tag: "vault",
          entries: [{ name: "KAGGLE_KEY" }],
        });
      });

      // The request that was in flight across sign-out completes normally.
      yield* Deferred.succeed(streamGate, undefined);
      const completed = yield* Effect.promise(() => inflight);
      expect(completed.status).toBe(200);
      expect(yield* Effect.promise(() => completed.text())).toBe("completed");
    }).pipe(
      Effect.scoped,
      Effect.provide(
        Layer.mergeAll(NodeHttpServer.layerTest, NodePlatformCrypto.layer, NodeServices.layer),
      ),
    ),
);

it("treats a launch secret of another length as a mismatch instead of throwing", () => {
  const secret = "c".repeat(64);
  expect(AccountHttp.isDesktopShell(secret, secret)).toBe(true);
  expect(AccountHttp.isDesktopShell("d".repeat(64), secret)).toBe(false);
  expect(AccountHttp.isDesktopShell("c".repeat(32), secret)).toBe(false);
  expect(AccountHttp.isDesktopShell(secret, "a short secret")).toBe(false);
  expect(AccountHttp.isDesktopShell(undefined, secret)).toBe(false);
  expect(AccountHttp.isDesktopShell(secret, "")).toBe(false);
  expect(AccountHttp.isDesktopShell(secret, undefined)).toBe(false);
});

it.live("records device heartbeats only for a session that may manage the account", () =>
  Effect.gen(function* () {
    const control = yield* Effect.promise(() => startControlMock());
    yield* Effect.addFinalizer(() => Effect.promise(() => control.close()));
    const context = yield* Layer.build(makeTestLayer(control.url));
    const account = Context.get(context, Account.Account);
    const password = "correct-horse-battery-staple";
    const email = "bea@example.test";

    const signup = yield* account.perform({ _tag: "signup", email, password }, true);
    expect(signup._tag).toBe("challenge");
    if (signup._tag !== "challenge") return;
    yield* account.perform(
      { _tag: "verify", email, challengeId: signup.challengeId, code: "123456", password },
      true,
    );

    const present = () =>
      control.users.get(email)?.devices.filter((device) => device.deviceId === "phone-1") ?? [];
    const heartbeat = {
      deviceId: "phone-1",
      os: "17.0",
      platform: "ios" as const,
      appVersion: "1.0.0",
    };

    const refused = yield* account
      .perform({ _tag: "heartbeat", device: heartbeat }, false)
      .pipe(Effect.flip);
    expect(refused).toMatchObject({ _tag: "AccountError", code: "forbidden" });
    expect(present()).toEqual([]);

    expect(yield* account.perform({ _tag: "heartbeat", device: heartbeat }, true)).toEqual({
      _tag: "done",
    });
    expect(present()).toHaveLength(1);
  }).pipe(Effect.provide(Layer.mergeAll(NodePlatformCrypto.layer, NodeServices.layer))),
);
