import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { Auth } from "./Auth.ts";
import type { ControlConfig } from "./config.ts";
import { makeCrypto } from "./crypto.ts";
import { ControlDatabase } from "./database.ts";
import { attempt } from "./errors.ts";

const make = Effect.fn("Settings.make")(function* (config: ControlConfig) {
  const auth = yield* Auth;
  const db = yield* ControlDatabase;
  const { encryptConfig, decryptConfig } = makeCrypto(config.masterKey);
  const entry = () =>
    db.get<{ value: string }>("SELECT value FROM settings WHERE name = 'geminiLiveKey'");

  const status = Effect.fn("Settings.status")(function* () {
    return yield* attempt(() => !!entry());
  });

  const getConfig = Effect.fn("Settings.getConfig")(function* (token: string) {
    yield* auth.requireUser(token);
    return yield* attempt(() => {
      const stored = entry();
      return { geminiLiveKey: stored ? decryptConfig(stored.value) : null };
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

  return { status, getConfig, setGeminiKey };
});

export class Settings extends Context.Service<Settings, Effect.Success<ReturnType<typeof make>>>()(
  "@ocean/control/Settings",
) {}
export const layer = (config: ControlConfig) => Layer.effect(Settings, make(config));
