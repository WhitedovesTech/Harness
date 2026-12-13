import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { Auth } from "./Auth.ts";
import type { ControlConfig } from "./config.ts";
import { makeCrypto } from "./crypto.ts";
import { ControlDatabase } from "./database.ts";
import { attempt, ControlError } from "./errors.ts";

// Must match the model the server opens its Live session with; the token locks it.
const geminiLiveModel = "models/gemini-transcribe-live-1";
const liveTokenLifetime = 5 * 60_000;
const newSessionLifetime = 60_000;
const GoogleAuthToken = Schema.Struct({
  name: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(512)),
});
const decodeGoogleAuthToken = Schema.decodeUnknownSync(GoogleAuthToken);
const iso = (time: number) => DateTime.formatIso(DateTime.makeUnsafe(time));

// Only this function sees the operator key in a request; the response carries a single-use token.
async function mintGeminiLiveToken(key: string, now: number) {
  // @effect-diagnostics-next-line globalFetch:off -- Control is the only process that holds the operator key.
  const response = await fetch("https://generativelanguage.googleapis.com/v1beta/auth_tokens", {
    method: "POST",
    headers: { "content-type": "application/json", "x-goog-api-key": key },
    body: JSON.stringify({
      uses: 1,
      expireTime: iso(now + liveTokenLifetime),
      newSessionExpireTime: iso(now + newSessionLifetime),
      bidiGenerateContentSetup: { model: geminiLiveModel },
    }),
    redirect: "error",
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw new Error("Gemini Live token request failed.");
  const { name } = decodeGoogleAuthToken(await response.json());
  return { token: name, expiresAt: iso(now + newSessionLifetime) };
}

const make = Effect.fn("Settings.make")(function* (config: ControlConfig) {
  const auth = yield* Auth;
  const clock = yield* Clock.Clock;
  const db = yield* ControlDatabase;
  const { encryptConfig, decryptConfig } = makeCrypto(config.masterKey);
  const entry = () =>
    db.get<{ value: string }>("SELECT value FROM settings WHERE name = 'geminiLiveKey'");

  const status = Effect.fn("Settings.status")(function* () {
    return yield* attempt(() => !!entry());
  });

  const getConfig = Effect.fn("Settings.getConfig")(function* (_account: import("./Auth.ts").User) {
    return { geminiLiveAvailable: yield* status() };
  });

  // NTREA: operator keys never leave Control; clients get single-use tokens.
  const liveToken = Effect.fn("Settings.liveToken")(function* (account: import("./Auth.ts").User) {
    yield* auth.limitLiveToken(account);
    const key = yield* attempt(() => {
      const stored = entry();
      if (!stored) throw new ControlError({ code: "unavailable" });
      return decryptConfig(stored.value);
    });
    const now = clock.currentTimeMillisUnsafe();
    return yield* Effect.tryPromise({
      try: () => mintGeminiLiveToken(key, now),
      catch: () => new ControlError({ code: "unavailable" }),
    });
  });

  const setGeminiKey = Effect.fn("Settings.setGeminiKey")(function* (key: string) {
    yield* attempt(() => {
      if (!key) {
        db.run("DELETE FROM settings WHERE name = 'geminiLiveKey'");
        return;
      }
      db.run(
        "INSERT INTO settings VALUES ('geminiLiveKey', ?) ON CONFLICT(name) DO UPDATE SET value = excluded.value",
        encryptConfig(key),
      );
    });
  });

  return { status, getConfig, liveToken, setGeminiKey };
});

export class Settings extends Context.Service<Settings, Effect.Success<ReturnType<typeof make>>>()(
  "@ocean/control/Settings",
) {}
export const layer = (config: ControlConfig) => Layer.effect(Settings, make(config));
