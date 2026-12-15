// @effect-diagnostics-next-line nodeBuiltinImport:off -- Compare the private shell credential in constant time.
import * as NodeCrypto from "node:crypto";
import {
  AuthAccessWriteScope,
  EnvironmentAuthenticatedPrincipal,
  EnvironmentHttpApi,
} from "@ocean/contracts";
import {
  ACCOUNT_SIGN_IN_PATH,
  DESKTOP_BEAST_MODE_STOP_PATH,
  DESKTOP_BROWSER_PAIRING_PATH,
  DESKTOP_UPDATE_ACCESS_PATH,
} from "@ocean/contracts/account";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import { EnvironmentAuth } from "../auth/EnvironmentAuth.ts";
import { BeastModeService } from "../beastMode/BeastModeService.ts";
import * as ServerConfig from "../config.ts";
import { Account } from "./Account.ts";

const updateSecret = process.env.OCEAN_TAURI_UPDATE_SECRET;
delete process.env.OCEAN_TAURI_UPDATE_SECRET;

const digest = (value: string) => NodeCrypto.createHash("sha256").update(value).digest();

// Hashing first keeps this constant-time without timingSafeEqual's length precondition throwing.
export const isDesktopShell = (presented: string | undefined, secret = updateSecret) =>
  secret !== undefined &&
  secret !== "" &&
  presented !== undefined &&
  /^[a-f0-9]{64}$/.test(presented) &&
  NodeCrypto.timingSafeEqual(digest(secret), digest(presented));

export const layer = HttpApiBuilder.group(EnvironmentHttpApi, "account", (handlers) =>
  Effect.gen(function* () {
    const account = yield* Account;
    return handlers.handle("perform", ({ payload }) =>
      Effect.gen(function* () {
        const session = yield* EnvironmentAuthenticatedPrincipal;
        return yield* account
          .perform(payload, session.scopes.has(AuthAccessWriteScope))
          .pipe(Effect.catch(Effect.succeed));
      }).pipe(Effect.withTracerEnabled(false)),
    );
  }),
);

// No account gate over workspace routes: a paired environment session is the
// boundary there. Older hosts answered `required: true` while signed out, and
// clients still honor that to point at the older host's sign-in.
export const layerSignInState = HttpRouter.add(
  "GET",
  ACCOUNT_SIGN_IN_PATH,
  Effect.succeed(
    HttpServerResponse.jsonUnsafe(
      { required: false },
      { headers: { "cache-control": "no-store" } },
    ),
  ).pipe(Effect.withTracerEnabled(false)),
);

// The shell receives this independent launch secret on both sides of its private loopback channel.
export const layerDesktopUpdates = HttpRouter.add(
  "POST",
  DESKTOP_UPDATE_ACCESS_PATH,
  Effect.gen(function* () {
    const account = yield* Account;
    const request = yield* HttpServerRequest.HttpServerRequest;
    if (!isDesktopShell(request.headers["x-ocean-update-secret"])) {
      return HttpServerResponse.empty({ status: 404 });
    }
    const access = yield* account.updateAccess;
    return access === null
      ? HttpServerResponse.empty({ status: 204 })
      : HttpServerResponse.jsonUnsafe(access, { headers: { "cache-control": "no-store" } });
  }).pipe(Effect.withTracerEnabled(false)),
);

// Stops Beast Mode for the shell's global hotkey. The shell holds the launch secret, so this needs
// no sign-in and works even when the app's window is hung or unfocused.
export const layerDesktopBeastModeStop = HttpRouter.add(
  "POST",
  DESKTOP_BEAST_MODE_STOP_PATH,
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    if (!isDesktopShell(request.headers["x-ocean-update-secret"])) {
      return HttpServerResponse.empty({ status: 404 });
    }
    yield* (yield* BeastModeService).stop;
    return HttpServerResponse.empty({ status: 204 });
  }).pipe(Effect.withTracerEnabled(false)),
);

// The tray's "Open in Browser" item gets a fresh one-time link so the browser lands signed in.
export const layerDesktopBrowserPairing = HttpRouter.add(
  "POST",
  DESKTOP_BROWSER_PAIRING_PATH,
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    if (!isDesktopShell(request.headers["x-ocean-update-secret"])) {
      return HttpServerResponse.empty({ status: 404 });
    }
    const config = yield* ServerConfig.ServerConfig;
    const issued = yield* (yield* EnvironmentAuth).createPairingLink({
      ttl: Duration.minutes(5),
      label: "Browser (desktop tray)",
    });
    return HttpServerResponse.jsonUnsafe(
      { pairingUrl: `http://127.0.0.1:${config.port}/pair#token=${issued.credential}` },
      { headers: { "cache-control": "no-store" } },
    );
  }).pipe(Effect.withTracerEnabled(false)),
);
