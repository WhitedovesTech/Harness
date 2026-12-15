import { ControlApi, ControlVaultRecord } from "@ocean/contracts/control";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import type { ControlConfig } from "./config.ts";
import {
  equal,
  makeCrypto,
  makePasswordHasher,
  newId,
  newToken,
  sixDigitCode,
  tokenHash,
} from "./crypto.ts";
import { ControlDatabase } from "./database.ts";
import { attempt, attemptAsync, ControlError } from "./errors.ts";
import { Mail } from "./Mail.ts";

const minute = 60_000;
const day = 24 * 60 * minute;
const challengeLifetime = 15 * minute;
const unverifiedLifetime = day;
const maxCodeAttempts = 5;
const iso = (time: number) => DateTime.formatIso(DateTime.makeUnsafe(time));

export interface User {
  readonly id: string;
  readonly email: string;
  readonly password_hash: string | null;
  readonly created_at: number;
  readonly verified_at: number | null;
  readonly disabled: number;
  readonly vault_version: number;
  readonly vault_record: string | null;
}

interface Admin {
  readonly id: string;
  readonly email: string;
  readonly password_hash: string;
}

interface PendingCode {
  readonly code_hash: string;
  readonly pending_password_hash: string | null;
  readonly attempts: number;
}

type Input<K extends keyof typeof ControlApi> = (typeof ControlApi)[K]["input"]["Type"];
type Device = Input<"heartbeat">;

const profile = (user: User) => ({
  id: user.id,
  email: user.email,
  createdAt: iso(user.created_at),
});

const decodeVault = Schema.decodeUnknownSync(ControlVaultRecord);
const vaultState = (user: User) => ({
  version: user.vault_version,
  record: user.vault_record === null ? null : decodeVault(JSON.parse(user.vault_record)),
});

const make = Effect.fn("Auth.make")(function* (config: ControlConfig) {
  const db = yield* ControlDatabase;
  const clock = yield* Clock.Clock;
  const mail = yield* Mail;
  const passwords = makePasswordHasher();
  const crypto = makeCrypto(config.masterKey);
  const byEmail = (email: string) => db.get<User>("SELECT * FROM users WHERE email = ?", email);
  const adminByEmail = (email: string) =>
    db.get<Admin>("SELECT * FROM admins WHERE email = ?", email);

  const bootstrapAdmin = Effect.fn("Auth.bootstrapAdmin")(function* () {
    const hasAdmin = yield* attempt(() => db.get("SELECT id FROM admins LIMIT 1"));
    if (hasAdmin) return;
    const bootstrap = config.admin;
    if (!bootstrap) {
      return yield* new ControlError({ code: "unavailable" });
    }
    const hash = yield* attemptAsync(() => passwords.hash(bootstrap.password));
    yield* attempt(() => {
      db.run(
        "INSERT INTO admins SELECT ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM admins)",
        newId(),
        bootstrap.email,
        hash,
      );
    });
  });

  const rate = (action: string, subject: string, maximum: number, now: number) => {
    const bucket = crypto.hmac("rate", action, subject);
    db.run("DELETE FROM rate_limits WHERE expires_at <= ?", now);
    const result = db.get<{ attempts: number }>(
      "INSERT INTO rate_limits VALUES (?, 1, ?) ON CONFLICT(bucket) DO UPDATE " +
        "SET attempts = attempts + 1 WHERE attempts < ? RETURNING attempts",
      bucket,
      now + 15 * minute,
      maximum,
    );
    if (!result) throw new ControlError({ code: "rate_limited" });
    return bucket;
  };

  const startChallenge = Effect.fn("Auth.startChallenge")(function* (
    purpose: "signup" | "reset",
    email: string,
    password: string | undefined,
    ip: string,
  ) {
    const now = clock.currentTimeMillisUnsafe();
    yield* attempt(() => {
      rate(purpose + "-ip", ip, 30, now);
      rate(purpose + "-email", email, 5, now);
    });
    const expiresAt = now + challengeLifetime;
    const challengeId = newId();
    const code = sixDigitCode();
    const pendingHash =
      password === undefined ? null : yield* attemptAsync(() => passwords.hash(password));
    const send = yield* attempt(() =>
      db.transaction(() => {
        db.run("DELETE FROM challenges WHERE expires_at <= ?", now);
        if (purpose === "signup") {
          // Anyone can start a signup for any address, so unclaimed rows must not pile up.
          db.run(
            "DELETE FROM users WHERE verified_at IS NULL AND created_at < ? " +
              "AND NOT EXISTS (SELECT 1 FROM challenges WHERE challenges.email = users.email)",
            now - unverifiedLifetime,
          );
          db.run(
            "INSERT INTO users(id,email,created_at) VALUES(?,?,?) ON CONFLICT(email) DO NOTHING",
            newId(),
            email,
            now,
          );
        }
        const user = byEmail(email);
        if (!user || user.disabled || (purpose === "signup") !== (user.verified_at === null)) {
          return false;
        }
        db.run(
          "INSERT INTO challenges(id,email,purpose,code_hash,pending_password_hash,expires_at) " +
            "VALUES(?,?,?,?,?,?)",
          challengeId,
          email,
          purpose,
          crypto.hmac("code", challengeId, code),
          pendingHash,
          expiresAt,
        );
        return true;
      }),
    );
    if (send) yield* mail.sendCode({ id: challengeId, email, purpose, code, expiresAt });
    return { challengeId, expiresAt: iso(expiresAt) };
  });

  const challenge = (purpose: "signup" | "reset", input: Input<"verify">, now: number) => {
    const pending = db.get<PendingCode>(
      "SELECT code_hash,pending_password_hash,attempts FROM challenges " +
        "WHERE id = ? AND email = ? AND purpose = ? AND expires_at > ?",
      input.challengeId,
      input.email,
      purpose,
      now,
    );
    if (!pending) throw new ControlError({ code: "unauthorized" });
    if (pending.attempts >= maxCodeAttempts) throw new ControlError({ code: "rate_limited" });
    if (!equal(pending.code_hash, crypto.hmac("code", input.challengeId, input.code))) {
      db.run("UPDATE challenges SET attempts = attempts + 1 WHERE id = ?", input.challengeId);
      throw new ControlError({ code: "unauthorized" });
    }
    return pending;
  };

  const createSession = (kind: "user" | "admin", id: string, now: number) => {
    const token = newToken();
    const expiresAt = now + (kind === "user" ? 30 * day : 8 * 60 * minute);
    db.run("DELETE FROM sessions WHERE expires_at <= ?", now);
    db.run(
      "INSERT INTO sessions VALUES(?,?,?,?)",
      tokenHash(token),
      kind === "user" ? id : null,
      kind === "admin" ? id : null,
      expiresAt,
    );
    return { token, expiresAt: iso(expiresAt) };
  };

  const user = (token: string) => {
    const result = db.get<User>(
      "SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id " +
        "WHERE s.token_hash = ? AND s.expires_at > ? AND u.disabled = 0",
      tokenHash(token),
      clock.currentTimeMillisUnsafe(),
    );
    if (!result) throw new ControlError({ code: "unauthorized" });
    return result;
  };

  const signup = Effect.fn("Auth.signup")(function* (input: Input<"signup">, ip: string) {
    return yield* startChallenge("signup", input.email.toLowerCase(), input.password, ip);
  });

  const verify = Effect.fn("Auth.verify")(function* (raw: Input<"verify">, ip: string) {
    const input = { ...raw, email: raw.email.toLowerCase() };
    const session = yield* attempt(() => {
      const now = clock.currentTimeMillisUnsafe();
      rate("verify-ip", ip, 60, now);
      const { pending_password_hash: hash } = challenge("signup", input, now);
      return db.transaction(() => {
        const account = db.get<User>(
          "UPDATE users SET password_hash = ?, verified_at = ?, last_login = ? " +
            "WHERE email = ? AND verified_at IS NULL AND disabled = 0 RETURNING *",
          hash,
          now,
          now,
          input.email,
        );
        if (!account) throw new ControlError({ code: "unauthorized" });
        db.run("DELETE FROM challenges WHERE email = ? AND purpose = 'signup'", input.email);
        audit(input.email, "user", ip, "verified", now);
        return { ...createSession("user", account.id, now), user: profile(account) };
      });
    });
    mail.removeUser(input.email);
    return session;
  });

  const audit = (email: string, kind: string, ip: string, outcome: string, now: number) => {
    const result = db.run(
      "INSERT INTO sign_ins(email,kind,ip,outcome,at) VALUES(?,?,?,?,?)",
      email,
      kind,
      ip,
      outcome,
      now,
    );
    db.run("DELETE FROM sign_ins WHERE id <= ?", Number(result.lastInsertRowid) - 10_000);
  };

  const authenticate = Effect.fn("Auth.authenticate")(function* (
    kind: "user" | "admin",
    credentials: Input<"login">,
    ip: string,
  ) {
    const email = credentials.email.toLowerCase();
    const now = clock.currentTimeMillisUnsafe();
    const bucket = yield* attempt(() => {
      rate("login-" + kind + "-ip", ip, 40, now);
      try {
        return rate("login-" + kind + "-email", email, 5, now);
      } catch (error) {
        audit(email, kind, ip, "locked", now);
        throw error;
      }
    });
    const find = () => {
      if (kind === "admin") return adminByEmail(email);
      const candidate = byEmail(email);
      return candidate?.verified_at != null && candidate.disabled === 0 ? candidate : undefined;
    };
    const account = yield* attempt(find);
    const matches = yield* attemptAsync(() =>
      passwords.matches(credentials.password, account?.password_hash),
    );
    return yield* attempt(() => {
      const current = find();
      if (
        !matches ||
        !account ||
        !current ||
        current.id !== account.id ||
        current.password_hash !== account.password_hash
      ) {
        audit(email, kind, ip, "denied", now);
        throw new ControlError({ code: "unauthorized" });
      }
      return db.transaction(() => {
        audit(email, kind, ip, "success", now);
        if (kind === "user")
          db.run("UPDATE users SET last_login = ? WHERE id = ?", now, current.id);
        db.run("DELETE FROM rate_limits WHERE bucket = ?", bucket);
        return { ...createSession(kind, current.id, now), account: current };
      });
    });
  });

  const login = Effect.fn("Auth.login")(function* (input: Input<"login">, ip: string) {
    const { account, ...session } = yield* authenticate("user", input, ip);
    return { ...session, user: profile(account as User) };
  });

  const adminLogin = Effect.fn("Auth.adminLogin")(function* (input: Input<"login">, ip: string) {
    const { token } = yield* authenticate("admin", input, ip);
    return token;
  });

  const adminSession = Effect.fn("Auth.adminSession")(function* (token: string) {
    return yield* attempt(() => {
      const admin = db.get<{ id: string; email: string }>(
        "SELECT a.id, a.email FROM sessions s JOIN admins a ON a.id = s.admin_id " +
          "WHERE s.token_hash = ? AND s.expires_at > ?",
        tokenHash(token),
        clock.currentTimeMillisUnsafe(),
      );
      if (!admin) throw new ControlError({ code: "unauthorized" });
      return { id: admin.id, email: admin.email, csrf: crypto.hmac("admin-csrf", token) };
    });
  });

  const adminLogout = Effect.fn("Auth.adminLogout")(function* (token: string) {
    yield* attempt(() =>
      db.run(
        "DELETE FROM sessions WHERE token_hash = ? AND admin_id IS NOT NULL",
        tokenHash(token),
      ),
    );
  });

  const logout = Effect.fn("Auth.logout")(function* (token: string, _account: User) {
    yield* attempt(() => {
      db.run("DELETE FROM sessions WHERE token_hash = ? AND user_id IS NOT NULL", tokenHash(token));
    });
  });

  const me = Effect.fn("Auth.me")(function* (account: User) {
    return yield* attempt(() => profile(account));
  });

  const requireUser = Effect.fn("Auth.requireUser")(function* (token: string) {
    return yield* attempt(() => user(token));
  });

  // Each Live token is a billable upstream session, so one account gets a small fixed budget.
  const limitLiveToken = Effect.fn("Auth.limitLiveToken")(function* (account: User) {
    yield* attempt(() => {
      rate("live-token-user", account.id, 10, clock.currentTimeMillisUnsafe());
    });
  });

  const forgotPassword = Effect.fn("Auth.forgotPassword")(function* (
    input: Input<"forgotPassword">,
    ip: string,
  ) {
    return yield* startChallenge("reset", input.email.toLowerCase(), undefined, ip);
  });

  const resetPassword = Effect.fn("Auth.resetPassword")(function* (
    raw: Input<"resetPassword">,
    ip: string,
  ) {
    const input = { ...raw, email: raw.email.toLowerCase() };
    yield* attempt(() => {
      const now = clock.currentTimeMillisUnsafe();
      rate("reset-code-ip", ip, 60, now);
      challenge("reset", input, now);
    });
    const hash = yield* attemptAsync(() => passwords.hash(input.newPassword));
    yield* attempt(() => {
      challenge("reset", input, clock.currentTimeMillisUnsafe());
      db.transaction(() => {
        const account = byEmail(input.email);
        if (account?.verified_at == null || account.disabled)
          throw new ControlError({ code: "unauthorized" });
        db.run(
          "UPDATE users SET password_hash = ?, vault_record = NULL, vault_version = vault_version + 1 " +
            "WHERE id = ?",
          hash,
          account.id,
        );
        db.run("DELETE FROM sessions WHERE user_id = ?", account.id);
        db.run("DELETE FROM challenges WHERE email = ?", account.email);
      });
    });
    mail.removeUser(input.email);
  });

  const changePassword = Effect.fn("Auth.changePassword")(function* (
    token: string,
    input: Input<"changePassword">,
    ip: string,
    account: User,
  ) {
    const { bucket } = yield* attempt(() => {
      const now = clock.currentTimeMillisUnsafe();
      rate("change-ip", ip, 40, now);
      return { bucket: rate("change-user", account.id, 5, now) };
    });
    if (
      !(yield* attemptAsync(() => passwords.matches(input.currentPassword, account.password_hash)))
    ) {
      return yield* new ControlError({ code: "unauthorized" });
    }
    const hash = yield* attemptAsync(() => passwords.hash(input.newPassword));
    const result = yield* attempt(() =>
      db.transaction(() => {
        const current = user(token);
        if (current.password_hash !== account.password_hash)
          throw new ControlError({ code: "unauthorized" });
        const vault = vaultState(current);
        if (vault.version !== input.vault.version || !!vault.record !== !!input.vault.wrap) {
          throw new ControlError({ code: "vault_conflict" });
        }
        const version = vault.version + 1;
        const record =
          vault.record && input.vault.wrap
            ? { ...vault.record, ...input.vault.wrap, version }
            : null;
        db.run(
          "UPDATE users SET password_hash = ?, vault_version = ?, vault_record = ? WHERE id = ?",
          hash,
          version,
          record ? JSON.stringify(record) : null,
          current.id,
        );
        db.run(
          "DELETE FROM sessions WHERE user_id = ? AND token_hash != ?",
          current.id,
          tokenHash(token),
        );
        db.run("DELETE FROM challenges WHERE email = ? AND purpose = 'reset'", current.email);
        db.run("DELETE FROM rate_limits WHERE bucket = ?", bucket);
        return { version, record };
      }),
    );
    mail.removeUser(account.email);
    return result;
  });

  const getVault = Effect.fn("Auth.getVault")(function* (account: User) {
    return yield* attempt(() => vaultState(account));
  });

  const putVault = Effect.fn("Auth.putVault")(function* (account: User, input: Input<"putVault">) {
    return yield* attempt(() =>
      db.transaction(() => {
        const current = byEmail(account.email);
        if (!current || current.id !== account.id || current.disabled)
          throw new ControlError({ code: "unauthorized" });
        if (current.vault_version !== input.version)
          throw new ControlError({ code: "vault_conflict" });
        const record = { ...input, version: input.version + 1 };
        db.run(
          "UPDATE users SET vault_version = ?, vault_record = ? WHERE id = ?",
          record.version,
          JSON.stringify(record),
          account.id,
        );
        return { version: record.version, record };
      }),
    );
  });

  const heartbeat = Effect.fn("Auth.heartbeat")(function* (
    account: User,
    input: Device,
    ip: string,
  ) {
    yield* attempt(() =>
      db.transaction(() => {
        const { id } = account;
        const now = clock.currentTimeMillisUnsafe();
        db.run("DELETE FROM devices WHERE user_id = ? AND last_seen < ?", id, now - 90 * day);
        const existing = db.get(
          "SELECT 1 FROM devices WHERE user_id = ? AND device_id = ?",
          id,
          input.deviceId,
        );
        if (!existing && db.get("SELECT 1 FROM devices WHERE user_id = ? LIMIT 1 OFFSET 127", id)) {
          throw new ControlError({ code: "conflict" });
        }
        db.run(
          "INSERT INTO devices(user_id,device_id,os,platform,app_version,last_seen,last_ip) " +
            "VALUES(?,?,?,?,?,?,?) ON CONFLICT(user_id,device_id) DO UPDATE SET " +
            "os = excluded.os, platform = excluded.platform, app_version = excluded.app_version, " +
            "last_seen = excluded.last_seen, last_ip = excluded.last_ip",
          id,
          input.deviceId,
          input.os,
          input.platform,
          input.appVersion,
          now,
          ip === "unknown" ? null : ip,
        );
      }),
    );
  });

  const devices = Effect.fn("Auth.devices")((account: User) =>
    attempt(() =>
      db
        .all<{
          device_id: string;
          os: string;
          platform: Device["platform"];
          app_version: string;
          last_seen: number;
        }>(
          "SELECT device_id, os, platform, app_version, last_seen FROM devices WHERE user_id = ? ORDER BY last_seen DESC",
          account.id,
        )
        .map((device) => ({
          deviceId: device.device_id,
          os: device.os,
          platform: device.platform,
          appVersion: device.app_version,
          lastSeen: iso(device.last_seen),
        })),
    ),
  );

  const users = Effect.fn("Auth.users")(function* (page: number) {
    return yield* attempt(() => {
      const accounts = db.all<{
        id: string;
        email: string;
        created_at: number;
        verified_at: number | null;
        last_login: number | null;
        disabled: number;
      }>(
        "SELECT id,email,created_at,verified_at,last_login,disabled FROM users ORDER BY created_at DESC, id LIMIT 51 OFFSET ?",
        page * 50,
      );
      return {
        hasNext: accounts.length > 50,
        accounts: accounts.slice(0, 50).map((account) => ({
          ...account,
          devices: db.all<{
            device_id: string;
            os: string;
            platform: string;
            app_version: string;
            last_seen: number;
          }>(
            "SELECT device_id,os,platform,app_version,last_seen FROM devices WHERE user_id = ? ORDER BY last_seen DESC",
            account.id,
          ),
        })),
      };
    });
  });

  const adminDevices = Effect.fn("Auth.adminDevices")(function* (page: number) {
    return yield* attempt(() => {
      const now = clock.currentTimeMillisUnsafe();
      const devices = db.all<{
        email: string;
        disabled: number;
        verified_at: number | null;
        device_id: string;
        os: string;
        platform: string;
        app_version: string;
        last_seen: number;
        last_ip: string | null;
      }>(
        "SELECT u.email, u.disabled, u.verified_at, d.device_id, d.os, d.platform, " +
          "d.app_version, d.last_seen, d.last_ip FROM devices d JOIN users u ON u.id = d.user_id " +
          "ORDER BY d.last_seen DESC, u.email ASC, d.device_id ASC LIMIT 51 OFFSET ?",
        page * 50,
      );
      return {
        hasNext: devices.length > 50,
        devices: devices.slice(0, 50).map((device) => ({
          email: device.email,
          disabled: device.disabled === 1,
          verified: device.verified_at !== null,
          deviceId: device.device_id,
          os: device.os,
          platform: device.platform,
          appVersion: device.app_version,
          lastSeen: device.last_seen,
          lastIp: device.last_ip,
          // Heartbeat prunes devices unseen for 90 days, but only when that user next
          // heartbeats, so older rows can remain listed here.
          stale: device.last_seen < now - 90 * day,
        })),
      };
    });
  });

  const signIns = Effect.fn("Auth.signIns")(function* (page: number) {
    return yield* attempt(() =>
      db.all<{
        email: string;
        kind: string;
        ip: string;
        outcome: string;
        at: number;
      }>(
        "SELECT email,kind,ip,outcome,at FROM sign_ins ORDER BY id DESC LIMIT 51 OFFSET ?",
        page * 50,
      ),
    );
  });

  const manageUser = Effect.fn("Auth.manageUser")(function* (
    id: string,
    action: "disable" | "enable" | "delete",
  ) {
    const email = yield* attempt(() =>
      db.transaction(() => {
        const account = db.get<User>("SELECT * FROM users WHERE id = ?", id);
        if (!account) throw new ControlError({ code: "not_found" });
        if (action === "delete") {
          db.run("DELETE FROM users WHERE id = ?", id);
          db.run("DELETE FROM sign_ins WHERE kind = 'user' AND email = ?", account.email);
        } else {
          db.run("UPDATE users SET disabled = ? WHERE id = ?", action === "disable" ? 1 : 0, id);
          if (action === "disable") db.run("DELETE FROM sessions WHERE user_id = ?", id);
        }
        if (action !== "enable") db.run("DELETE FROM challenges WHERE email = ?", account.email);
        return account.email;
      }),
    );
    if (action !== "enable") mail.removeUser(email);
  });

  return {
    bootstrapAdmin,
    signup,
    verify,
    login,
    logout,
    me,
    forgotPassword,
    resetPassword,
    changePassword,
    getVault,
    putVault,
    heartbeat,
    devices,
    requireUser,
    limitLiveToken,
    adminLogin,
    adminSession,
    adminLogout,
    users,
    adminDevices,
    signIns,
    manageUser,
  };
});

export class Auth extends Context.Service<Auth, Effect.Success<ReturnType<typeof make>>>()(
  "@ocean/control/Auth",
) {}
export const layer = (config: ControlConfig) => Layer.effect(Auth, make(config));
