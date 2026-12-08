// @effect-diagnostics-next-line nodeBuiltinImport:off -- Generate buffers used directly by the Control cryptography.
import * as NodeCrypto from "node:crypto";
import { AccountError, type AccountAction, type AccountResult } from "@ocean/contracts/account";
import { ControlApi } from "@ocean/contracts/control";
import { VAULT_MAX_ENTRIES_PER_PROJECT, VaultEntry, VaultSetInput } from "@ocean/contracts";
import * as HostProcess from "@ocean/shared/HostProcess";
import * as Context from "effect/Context";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Deferred from "effect/Deferred";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import packageJson from "../../package.json" with { type: "json" };
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import { authCredential, open, seal, unwrapKey, wrapKey } from "./crypto.ts";
import { protectSession } from "./sessionStorage.ts";

declare const __OCEAN_BUILD_CONTROL_URL__: string | undefined;
const defaultAddress =
  (typeof __OCEAN_BUILD_CONTROL_URL__ === "undefined"
    ? process.env.OCEAN_CONTROL_URL
    : __OCEAN_BUILD_CONTROL_URL__) || "http://127.0.0.1:4100";
const sessionFile = "control-session";
const addressFile = "control-address";
const tauriVersion = process.env.OCEAN_TAURI_VERSION;
const text = new TextEncoder();
const decoder = new TextDecoder();
const StoredSession = Schema.fromJsonString(
  Schema.Struct({
    address: Schema.String,
    session: ControlApi.login.output,
    vaultKey: Schema.String,
  }),
);
const Entries = Schema.fromJsonString(
  Schema.Record(
    Schema.String,
    Schema.Struct({
      value: VaultSetInput.fields.value,
      createdAt: VaultEntry.fields.createdAt,
      updatedAt: VaultEntry.fields.updatedAt,
    }),
  ),
);
type Entries = typeof Entries.Type;
type Route = keyof typeof ControlApi;
type Input<K extends Route> = (typeof ControlApi)[K]["input"]["Type"];
type Output<K extends Route> = (typeof ControlApi)[K]["output"]["Type"];
const decodeControlError = Schema.decodeUnknownOption(ControlApi.me.error);
const controlDecoders = new Map(
  Object.entries(ControlApi).map(([name, route]) => [name, Schema.decodeUnknownSync(route.output)]),
);
const isAccountError = Schema.is(AccountError);
const decodeStoredSession = Schema.decodeEffect(StoredSession);
const encodeStoredSession = Schema.encodeEffect(StoredSession);
const decodeEntries = Schema.decodeEffect(Entries);
const encodeEntries = Schema.encodeEffect(Entries);

function controlOrigin(address: string) {
  const url = new URL(address.trim());
  const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (
    (url.protocol !== "https:" && !(url.protocol === "http:" && loopback)) ||
    url.username ||
    url.password ||
    url.pathname !== "/" ||
    url.search ||
    url.hash
  )
    throw new AccountError({ code: "invalid_address" });
  return url.origin;
}

async function fetchControl<K extends Route>(
  origin: string,
  name: K,
  input: Input<K>,
  token: string | undefined,
  signal: AbortSignal,
): Promise<Output<K>> {
  const route = ControlApi[name];
  // @effect-diagnostics-next-line globalFetch:off -- Keep the Control bearer out of the environment's HTTP tracing.
  const response = await fetch(origin + route.path, {
    method: route.method,
    headers: {
      ...(token === undefined ? {} : { authorization: `Bearer ${token}` }),
      ...(input === undefined ? {} : { "content-type": "application/json" }),
    },
    ...(input === undefined ? {} : { body: JSON.stringify(input) }),
    redirect: "error",
    signal: AbortSignal.any([signal, AbortSignal.timeout(12_000)]),
  });
  if (response.status !== route.success) {
    const result = decodeControlError(await response.json());
    const code = Option.getOrUndefined(result)?.error;
    if (code && code !== "internal_error" && code !== "not_found") throw new AccountError({ code });
    throw new AccountError({ code: "unavailable" });
  }
  // The route key determines the schema and its output type together.
  return controlDecoders.get(name)!(
    response.status === 204 ? undefined : await response.json(),
  ) as Output<K>;
}

const request = <K extends Route>(origin: string, name: K, input: Input<K>, token?: string) =>
  Effect.tryPromise({
    try: (signal) => fetchControl(origin, name, input, token, signal),
    catch: (cause) => (isAccountError(cause) ? cause : unavailable()),
  });

const unavailable = () => new AccountError({ code: "unavailable" });
const crypto = <A>(run: () => Promise<A>, code: AccountError["code"] = "unavailable") =>
  Effect.tryPromise({ try: run, catch: () => new AccountError({ code }) });

const make = Effect.gen(function* () {
  const store = yield* ServerSecretStore.ServerSecretStore;
  const config = yield* ServerConfig.ServerConfig;
  const platform = yield* HostProcess.Platform;
  const clock = yield* Clock.Clock;
  const appVersion = tauriVersion || packageJson.version;
  const lock = yield* Semaphore.make(1);
  const deviceId = yield* store
    .getOrCreateRandom("control-device-id", 16)
    .pipe(Effect.map((bytes) => Buffer.from(bytes).toString("hex")));
  const savedAddress = yield* store.get(addressFile);
  let address = controlOrigin(
    Option.match(savedAddress, {
      onSome: (bytes) => decoder.decode(bytes),
      onNone: () => defaultAddress,
    }),
  );
  let session: Output<"login"> | undefined;
  let key: Buffer | undefined;
  let geminiKey: string | null = null;
  let signOut = yield* Deferred.make<void>();

  const savedSession = yield* store.get(sessionFile);
  if (Option.isSome(savedSession)) {
    const saved = yield* protectSession(platform, savedSession.value, "Unprotect").pipe(
      Effect.flatMap((bytes) => decodeStoredSession(decoder.decode(bytes))),
      Effect.option,
    );
    if (
      Option.isSome(saved) &&
      saved.value.address === address &&
      Date.parse(saved.value.session.expiresAt) > clock.currentTimeMillisUnsafe()
    ) {
      session = saved.value.session;
      key = Buffer.from(saved.value.vaultKey, "base64url");
    } else {
      yield* store.remove(sessionFile);
    }
  }

  const activeSession = () =>
    session && Date.parse(session.expiresAt) > clock.currentTimeMillisUnsafe()
      ? session
      : undefined;
  const clear = Effect.gen(function* () {
    yield* store.remove(sessionFile).pipe(Effect.mapError(unavailable));
    session = undefined;
    key?.fill(0);
    key = undefined;
    geminiKey = null;
    yield* Deferred.succeed(signOut, undefined);
    signOut = yield* Deferred.make<void>();
  }).pipe(Effect.uninterruptible);
  const authenticated = Effect.fn("Account.authenticated")(function* <K extends Route>(
    name: K,
    input: Input<K>,
  ) {
    const active = activeSession();
    if (!active) return yield* new AccountError({ code: "unauthorized" });
    return yield* request(address, name, input, active.token).pipe(
      Effect.tapError((error) =>
        error.code === "unauthorized" && name !== "changePassword" && session === active
          ? clear
          : Effect.void,
      ),
    );
  });
  const derive = (email: string, password: string) => crypto(() => authCredential(email, password));
  const loadEntries = Effect.fn("Account.loadEntries")(function* () {
    const state = yield* authenticated("getVault", undefined);
    const vaultKey = key;
    if (!state.record || !vaultKey) return yield* new AccountError({ code: "vault_locked" });
    const record = state.record;
    const plaintext = yield* Effect.try({
      try: () => open(vaultKey, record.iv, record.ciphertext),
      catch: () => new AccountError({ code: "vault_locked" }),
    });
    const entries = yield* decodeEntries(plaintext.toString("utf8")).pipe(
      Effect.ensuring(Effect.sync(() => plaintext.fill(0))),
      Effect.mapError(() => new AccountError({ code: "vault_locked" })),
    );
    return { entries, record, vaultKey };
  });
  const heartbeat = Effect.fn("Account.heartbeat")(function* () {
    if (!activeSession()) {
      if (session) yield* clear;
      return;
    }
    yield* authenticated("heartbeat", {
      deviceId,
      os: platform,
      platform: tauriVersion || config.mode === "desktop" ? "desktop" : "web",
      appVersion,
    });
    geminiKey = (yield* authenticated("getConfig", undefined)).geminiLiveKey;
  });

  const start = Effect.fn("Account.start")(function* (next: Output<"login">, password: string) {
    const unlock = Effect.gen(function* () {
      const state = yield* request(address, "getVault", undefined, next.token);
      const existing = state.record;
      if (existing) return yield* crypto(() => unwrapKey(existing, password), "vault_locked");
      const freshKey = NodeCrypto.randomBytes(32);
      const wrap = yield* crypto(() => wrapKey(freshKey, password));
      const written = yield* request(
        address,
        "putVault",
        {
          ...wrap,
          ...seal(freshKey, Buffer.from("{}")),
          version: state.version,
        },
        next.token,
      ).pipe(Effect.result);
      if (written._tag === "Success") return freshKey;
      freshKey.fill(0);
      if (written.failure.code !== "vault_conflict") return yield* written.failure;
      const latest = (yield* request(address, "getVault", undefined, next.token)).record;
      if (!latest) return yield* written.failure;
      return yield* crypto(() => unwrapKey(latest, password), "vault_locked");
    });
    yield* Effect.gen(function* () {
      const vaultKey = yield* unlock;
      const json = yield* encodeStoredSession({
        address,
        session: next,
        vaultKey: vaultKey.toString("base64url"),
      }).pipe(Effect.mapError(unavailable));
      const bytes = text.encode(json);
      yield* protectSession(platform, bytes, "Protect").pipe(
        Effect.flatMap((protectedBytes) => store.set(sessionFile, protectedBytes)),
        Effect.mapError(unavailable),
        Effect.ensuring(Effect.sync(() => bytes.fill(0))),
      );
      session = next;
      key = vaultKey;
      yield* heartbeat().pipe(Effect.ignore);
    }).pipe(
      Effect.tapError(() => request(address, "logout", undefined, next.token).pipe(Effect.ignore)),
    );
  });

  const perform = Effect.fn("Account.perform")(function* (
    input: AccountAction,
    canManage: boolean,
  ): Effect.fn.Return<AccountResult, AccountError> {
    if (input._tag === "status")
      return {
        _tag: "status",
        profile: activeSession()?.user ?? null,
        address,
        appVersion,
        canManage,
        geminiLiveAvailable: Boolean(activeSession() && geminiKey),
      };
    if (input._tag === "heartbeat") {
      yield* authenticated("heartbeat", input.device);
      return { _tag: "done" };
    }
    if (!canManage) return yield* new AccountError({ code: "forbidden" });
    switch (input._tag) {
      case "setAddress": {
        const origin = yield* Effect.try({
          try: () => controlOrigin(input.address),
          catch: () => new AccountError({ code: "invalid_address" }),
        });
        if (origin === address) break;
        const current = session;
        const previousAddress = address;
        yield* clear;
        yield* store.set(addressFile, text.encode(origin)).pipe(Effect.mapError(unavailable));
        address = origin;
        if (current)
          yield* request(previousAddress, "logout", undefined, current.token).pipe(Effect.ignore);
        break;
      }
      case "signup": {
        if (activeSession()) return yield* new AccountError({ code: "conflict" });
        const email = input.email.toLowerCase();
        return {
          _tag: "challenge",
          ...(yield* request(address, "signup", {
            email,
            password: yield* derive(email, input.password),
          })),
        };
      }
      case "login": {
        if (activeSession()) return yield* new AccountError({ code: "conflict" });
        const email = input.email.toLowerCase();
        yield* start(
          yield* request(address, "login", {
            email,
            password: yield* derive(email, input.password),
          }),
          input.password,
        );
        break;
      }
      case "verify": {
        if (activeSession()) return yield* new AccountError({ code: "conflict" });
        const { email, code, challengeId, password } = input;
        const verified = yield* request(address, "verify", {
          email: email.toLowerCase(),
          code,
          challengeId,
        });
        // Confirm the supplied passphrase before creating the first vault record.
        yield* request(address, "logout", undefined, verified.token);
        const proof = yield* derive(verified.user.email, password);
        yield* start(
          yield* request(address, "login", { email: verified.user.email, password: proof }),
          password,
        );
        break;
      }
      case "forgotPassword":
        if (activeSession()) return yield* new AccountError({ code: "conflict" });
        return {
          _tag: "challenge",
          ...(yield* request(address, "forgotPassword", { email: input.email.toLowerCase() })),
        };
      case "resetPassword": {
        if (activeSession()) return yield* new AccountError({ code: "conflict" });
        const email = input.email.toLowerCase();
        yield* request(address, "resetPassword", {
          email,
          code: input.code,
          challengeId: input.challengeId,
          newPassword: yield* derive(email, input.newPassword),
        });
        break;
      }
      case "logout": {
        const current = session;
        yield* clear;
        if (current)
          yield* request(address, "logout", undefined, current.token).pipe(Effect.ignore);
        break;
      }
      case "changePassword": {
        const current = activeSession();
        if (!current || !key) return yield* new AccountError({ code: "unauthorized" });
        const { record, vaultKey } = yield* loadEntries();
        yield* authenticated("changePassword", {
          currentPassword: yield* derive(current.user.email, input.currentPassword),
          newPassword: yield* derive(current.user.email, input.newPassword),
          vault: {
            version: record.version,
            wrap: yield* crypto(() => wrapKey(vaultKey, input.newPassword)),
          },
        });
        break;
      }
      case "devices":
        return { _tag: "devices", devices: yield* authenticated("devices", undefined) };
      case "vaultList":
      case "vaultSet":
      case "vaultRemove": {
        const { entries, record, vaultKey } = yield* loadEntries();
        const next = new Map(Object.entries(entries));
        if (input._tag === "vaultSet") {
          const prior = next.get(input.name);
          if (!prior && next.size >= VAULT_MAX_ENTRIES_PER_PROJECT)
            return yield* new AccountError({ code: "too_large" });
          const now = DateTime.formatIso(yield* DateTime.now);
          next.set(input.name, {
            value: input.value,
            createdAt: prior?.createdAt ?? now,
            updatedAt: now,
          });
        } else if (input._tag === "vaultRemove") {
          next.delete(input.name);
        }
        if (input._tag !== "vaultList") {
          const json = yield* encodeEntries(Object.fromEntries(next)).pipe(
            Effect.mapError(unavailable),
          );
          const encrypted = seal(vaultKey, Buffer.from(json));
          if (encrypted.ciphertext.length > 1_400_000)
            return yield* new AccountError({ code: "too_large" });
          yield* authenticated("putVault", { ...record, ...encrypted });
        }
        return {
          _tag: "vault",
          entries: Array.from(next, ([name, { createdAt, updatedAt }]) => ({
            name,
            createdAt,
            updatedAt,
          })).toSorted((a, b) => a.name.localeCompare(b.name)),
        };
      }
    }
    return { _tag: "done" };
  });

  yield* heartbeat().pipe(
    Effect.ignore,
    lock.withPermits(1),
    Effect.repeat(Schedule.spaced("15 minutes")),
    Effect.forkScoped,
  );

  return {
    perform: (input: AccountAction, canManage: boolean) =>
      perform(input, canManage).pipe(lock.withPermits(1)),
    lease: Effect.sync(() => {
      const current = activeSession();
      if (!current) return null;
      return Deferred.await(signOut).pipe(
        Effect.timeoutOrElse({
          duration: Date.parse(current.expiresAt) - clock.currentTimeMillisUnsafe(),
          orElse: () => Effect.void,
        }),
      );
    }),
    geminiKey: Effect.sync(() => (activeSession() ? geminiKey : null)),
    updateAccess: Effect.sync(() => {
      const current = activeSession();
      return current ? { address, token: current.token } : null;
    }),
    vaultEntries: loadEntries().pipe(
      Effect.map(({ entries }) => entries),
      lock.withPermits(1),
    ),
  };
});

export class Account extends Context.Service<Account, Effect.Success<typeof make>>()(
  "ocean/account/Account",
) {}

export const layer = Layer.effect(Account, make);
