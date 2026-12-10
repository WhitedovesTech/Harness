// @effect-diagnostics-next-line nodeBuiltinImport:off -- Compare the private shell credential in constant time.
import * as NodeCrypto from "node:crypto";
import {
  AuthAccessWriteScope,
  EnvironmentAuthenticatedPrincipal,
  EnvironmentHttpApi,
} from "@ocean/contracts";
import {
  ACCOUNT_PATH,
  ACCOUNT_SIGN_IN_PATH,
  DESKTOP_BEAST_MODE_STOP_PATH,
  DESKTOP_UPDATE_ACCESS_PATH,
} from "@ocean/contracts/account";
import * as Effect from "effect/Effect";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import * as Layer from "effect/Layer";
import { BeastModeService } from "../beastMode/BeastModeService.ts";
import { Account } from "./Account.ts";

const updateSecret = process.env.OCEAN_TAURI_UPDATE_SECRET;
delete process.env.OCEAN_TAURI_UPDATE_SECRET;

const isDesktopShell = (presented: string | undefined) =>
  updateSecret !== undefined &&
  updateSecret !== "" &&
  presented !== undefined &&
  /^[a-f0-9]{64}$/.test(presented) &&
  NodeCrypto.timingSafeEqual(Buffer.from(updateSecret), Buffer.from(presented));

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

// The router matches case-insensitively, decodes percent-escapes and ignores repeated slashes, so
// the gate must judge the same canonical path or a variant such as `/API/x` or `//api/x` walks past.
function canonicalGatePath(target: string) {
  let path = target.split(/[?#]/, 1)[0] ?? "";
  try {
    // Decode to a fixed point: a double-encoded name is refused rather than trusted to stay inert.
    for (let pass = 0; pass < 4; pass++) {
      const next = decodeURIComponent(path);
      if (next === path) break;
      path = next;
    }
  } catch {
    return "/api/malformed";
  }
  const segments: string[] = [];
  for (const segment of path.replaceAll("\\", "/").split("/")) {
    if (segment === "" || segment === ".") continue;
    if (segment === "..") segments.pop();
    else segments.push(segment.toLowerCase());
  }
  return "/" + segments.join("/");
}

const isGated = (path: string) =>
  path === "/api" ||
  path.startsWith("/api/") ||
  path === "/ws" ||
  path.startsWith("/ws/") ||
  path === "/mcp" ||
  path.startsWith("/mcp/") ||
  path.startsWith("/oauth/mcp/");

const bootstrapPaths = new Set(
  [
    ACCOUNT_PATH,
    DESKTOP_UPDATE_ACCESS_PATH,
    // The kill switch must work whatever the account state, or it is not a kill switch.
    DESKTOP_BEAST_MODE_STOP_PATH,
    "/api/auth/session",
    "/api/auth/browser-session",
    "/api/auth/websocket-ticket",
    "/api/auth/websocket-ticket/rpc",
    "/api/t3-connect/health",
    "/api/t3-connect/mint-credential",
  ].map((path) => path.toLowerCase()),
);

export const layerGate = Layer.unwrap(
  Effect.gen(function* () {
    const account = yield* Account;
    return HttpRouter.middleware(
      (httpEffect) =>
        Effect.gen(function* () {
          const request = yield* HttpServerRequest.HttpServerRequest;
          const path = canonicalGatePath(request.url);
          if (!isGated(path) || bootstrapPaths.has(path)) return yield* httpEffect;
          const denied = HttpServerResponse.jsonUnsafe(
            { code: "account_required" },
            { status: 403 },
          );
          const lease = yield* account.lease;
          if (!lease) return denied;
          return yield* Effect.raceFirst(httpEffect, lease.pipe(Effect.as(denied)));
        }),
      { global: true },
    );
  }),
);

// A paired device reads this before it gives up on a refused socket, so it can tell a
// signed-out host from an unreachable one. It stays outside the gate for that reason.
export const layerSignInState = HttpRouter.add(
  "GET",
  ACCOUNT_SIGN_IN_PATH,
  Effect.gen(function* () {
    const account = yield* Account;
    return HttpServerResponse.jsonUnsafe(
      { required: !(yield* account.signedIn) },
      { headers: { "cache-control": "no-store" } },
    );
  }).pipe(Effect.withTracerEnabled(false)),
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
