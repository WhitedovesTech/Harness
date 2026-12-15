// @effect-diagnostics-next-line nodeBuiltinImport:off -- Backpressure for the inbound Node HTTP request.
import * as NodeFS from "node:fs";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- File handles stream directly into the outbound Node HTTP response.
import * as NodeFSP from "node:fs/promises";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- Own the native HTTP listener and its request and response streams.
import * as NodeHttp from "node:http";
import * as NodeNet from "node:net";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- Propagate aborts across native installer streams.
import * as NodeStreamPromises from "node:stream/promises";
import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem";
import * as NodePath from "@effect/platform-node/NodePath";
import {
  ControlApi,
  ControlAdminCredentials,
  ControlErrorStatus,
  type ControlErrorCode,
} from "@ocean/contracts/control";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as ManagedRuntime from "effect/ManagedRuntime";
import * as Schema from "effect/Schema";
import * as adminView from "./adminView.ts";
import * as Auth from "./Auth.ts";
import type { ControlConfig } from "./config.ts";
import { equal } from "./crypto.ts";
import * as Database from "./database.ts";
import { ControlError, isControlError } from "./errors.ts";
import * as Mail from "./Mail.ts";
import * as Releases from "./Releases.ts";
import { createRateLimiter, createUploadSlots } from "./rateLimit.ts";
import * as Settings from "./Settings.ts";

type ErrorCode = typeof ControlErrorCode.Type;
const statusFor = ControlErrorStatus;
const adminErrors: Partial<Record<ErrorCode, string>> = {
  bad_request: "Check the form fields and try again.",
  unauthorized: "Sign-in failed.",
  forbidden: "This request could not be verified. Reload the page and try again.",
  not_found: "This item could not be found.",
  conflict: "This change conflicts with existing data.",
  rate_limited: "Too many attempts. Try again in 15 minutes.",
};
const jsonType = "application/json";
const formType = "application/x-www-form-urlencoded";
const binaryType = "application/octet-stream";

function decode<A>(schema: Schema.Decoder<A>, value: unknown) {
  try {
    return Schema.decodeUnknownSync(schema, { onExcessProperty: "error" })(value);
  } catch {
    throw new ControlError({ code: "bad_request" });
  }
}

function header(request: NodeHttp.IncomingMessage, name: string) {
  const value = request.headers[name];
  return typeof value === "string" ? value : "";
}

function contentType(request: NodeHttp.IncomingMessage) {
  return header(request, "content-type").split(";", 1)[0]?.trim().toLowerCase();
}

// The listener's request timeout has to cover installer uploads, so small JSON and form bodies get
// their own deadline: an unauthenticated client cannot hold a connection by dripping bytes.
async function body(
  request: NodeHttp.IncomingMessage,
  type: string,
  limit: number,
  timeoutMs: number,
) {
  if (contentType(request) !== type) throw new ControlError({ code: "bad_request" });
  if (Number(header(request, "content-length")) > limit)
    throw new ControlError({ code: "too_large" });
  let length = 0;
  let timedOut = false;
  const chunks: Buffer[] = [];
  // @effect-diagnostics-next-line globalTimers:off -- IncomingMessage body deadline runs outside Effect.
  const timer = setTimeout(() => {
    timedOut = true;
    request.destroy();
  }, timeoutMs);
  try {
    for await (const chunk of request.iterator({ destroyOnReturn: false })) {
      const bytes = Buffer.from(chunk);
      length += bytes.length;
      if (length > limit) throw new ControlError({ code: "too_large" });
      chunks.push(bytes);
    }
  } catch (error) {
    if (timedOut) throw new ControlError({ code: "bad_request" });
    throw error;
  } finally {
    clearTimeout(timer);
  }
  if (timedOut) throw new ControlError({ code: "bad_request" });
  return Buffer.concat(chunks).toString("utf8");
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    throw new ControlError({ code: "bad_request" });
  }
}

function pathParams(groups: Record<string, string | undefined>) {
  try {
    return Object.fromEntries(
      Object.entries(groups).map(([key, value]) => [key, value && decodeURIComponent(value)]),
    );
  } catch {
    throw new ControlError({ code: "bad_request" });
  }
}

function send(
  response: NodeHttp.ServerResponse,
  status: number,
  content?: string | Buffer,
  type = jsonType,
) {
  if (content === undefined) {
    response.writeHead(status).end();
    return;
  }
  response
    .writeHead(status, { "content-type": type, "content-length": Buffer.byteLength(content) })
    .end(content);
}

const html = (response: NodeHttp.ServerResponse, content: string, status = 200) =>
  send(response, status, content, "text/html; charset=utf-8");
const redirect = (response: NodeHttp.ServerResponse, path: string) =>
  response.writeHead(303, { location: path }).end();

function requestIp(request: NodeHttp.IncomingMessage, config: ControlConfig) {
  const forwarded = header(request, "x-forwarded-for").split(",").at(-1)?.trim();
  const ip =
    config.trustProxy && forwarded && NodeNet.isIP(forwarded)
      ? forwarded
      : (request.socket.remoteAddress ?? "unknown");
  return ip.replace(/^::ffff:/i, "");
}

function setHeaders(response: NodeHttp.ServerResponse, config: ControlConfig) {
  response.setHeader("cache-control", "no-store");
  response.setHeader("x-content-type-options", "nosniff");
  response.setHeader("x-frame-options", "DENY");
  response.setHeader("referrer-policy", "same-origin");
  response.setHeader("permissions-policy", "camera=(), microphone=(), geolocation=()");
  response.setHeader(
    "content-security-policy",
    "default-src 'none'; style-src 'self'; script-src 'self'; connect-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
  );
  if (config.secure) response.setHeader("strict-transport-security", "max-age=31536000");
}

function handleError(response: NodeHttp.ServerResponse, error: unknown) {
  const code = isControlError(error) ? error.code : "internal_error";
  if (code === "internal_error") {
    const cause = isControlError(error) ? error.cause : error;
    Effect.runSync(
      Effect.logError(
        "Ocean Control request failed",
        cause instanceof Error ? cause.name : typeof cause,
      ),
    );
  }
  if (response.headersSent || response.destroyed) {
    response.destroy();
    return;
  }
  if (code === "rate_limited" && !response.hasHeader("retry-after"))
    response.setHeader("retry-after", "900");
  if (code === "too_large") response.setHeader("connection", "close");
  send(
    response,
    statusFor[code],
    JSON.stringify({
      error: code,
      ...(isControlError(error) && error.cause === "invalid_update_signature"
        ? { message: "The update signature is not valid for this release." }
        : {}),
    }),
  );
}

const Id = ControlApi.downloadUpdate.input.fields.id;
const UserAction = Schema.Struct({
  id: Id,
  action: Schema.Literals(["disable", "enable", "delete"]),
});
const SettingAction = Schema.Struct({
  action: Schema.Literals(["save", "clear"]),
  key: Schema.String.check(Schema.isMaxLength(512)),
});

function cookieToken(request: NodeHttp.IncomingMessage) {
  const raw = header(request, "cookie").match(
    /(?:^|;\s*)ocean_control_admin=([A-Za-z0-9_-]{43})(?:;|$)/,
  );
  return raw?.[1] ?? "";
}

function sessionCookie(config: ControlConfig, token: string) {
  const ttl = token ? 8 * 60 * 60 : 0;
  return (
    "ocean_control_admin=" +
    token +
    "; Path=/admin; HttpOnly; SameSite=Strict; Max-Age=" +
    ttl +
    (config.secure ? "; Secure" : "")
  );
}

const layers = (config: ControlConfig) =>
  Layer.mergeAll(Releases.layer(config), Settings.layer(config)).pipe(
    Layer.provideMerge(Auth.layer(config)),
    Layer.provideMerge(Layer.mergeAll(Database.layer(config.dataDir), Mail.layer(config.smtp))),
    Layer.provide(Layer.mergeAll(NodeFileSystem.layer, NodePath.layer)),
  );

export async function createControlServer(
  config: ControlConfig,
  options: { readonly bodyTimeoutMs?: number; readonly clock?: () => number } = {},
) {
  const bodyTimeoutMs = options.bodyTimeoutMs ?? 10_000;
  const limiter = createRateLimiter(options.clock);
  const slots = createUploadSlots();
  const gate = (response: NodeHttp.ServerResponse, key: string, limit: number) => {
    const result = limiter.take(key, limit, 60_000);
    if (!result.ok) {
      response.setHeader("retry-after", String(result.retryAfterSeconds));
      throw new ControlError({ code: "rate_limited" });
    }
  };
  const runtime = ManagedRuntime.make(layers(config));
  const run = runtime.runPromise.bind(runtime);
  try {
    const { auth, releases, settings, mail } = await run(
      Effect.gen(function* () {
        const auth = yield* Auth.Auth;
        yield* auth.bootstrapAdmin();
        return {
          auth,
          releases: yield* Releases.Releases,
          settings: yield* Settings.Settings,
          mail: yield* Mail.Mail,
        };
      }),
    );
    const [style, uploadScript] = await Promise.all([
      NodeFSP.readFile(new URL("../public/admin.css", import.meta.url)),
      NodeFSP.readFile(new URL("../public/upload.js", import.meta.url)),
    ]);

    const api = <Input, Output>(
      route: {
        method: string;
        path: string;
        access: "public" | "bearer";
        success: number;
        input: Schema.Decoder<Input>;
        output: Schema.Decoder<Output>;
      },
      handler: (
        input: NoInfer<Input>,
        token: string,
        ip: string,
        account: Auth.User,
      ) => Effect.Effect<NoInfer<Output>, ControlError>,
    ) => ({
      ...route,
      pattern: new URLPattern({ pathname: route.path }),
      run: async (
        request: NodeHttp.IncomingMessage,
        response: NodeHttp.ServerResponse,
        groups: Record<string, string | undefined>,
      ) => {
        const token =
          route.access === "bearer"
            ? /^Bearer ([A-Za-z0-9_-]{43})$/i.exec(header(request, "authorization"))?.[1]
            : "";
        if (token === undefined) throw new ControlError({ code: "unauthorized" });
        const account = route.access === "bearer" ? await run(auth.requireUser(token)) : undefined;
        if (account) {
          // NTREA: Limit verified accounts before decoding request bodies.
          gate(response, `account:${account.id}:api`, 120);
        }
        const requestPayload =
          route.input.ast === Schema.Void.ast
            ? undefined
            : route.method === "GET"
              ? pathParams(groups)
              : parseJson(
                  await body(
                    request,
                    jsonType,
                    route.path === ControlApi.putVault.path ? 1_405_000 : 8_192,
                    bodyTimeoutMs,
                  ),
                );
        const output = await run(
          handler(decode(route.input, requestPayload), token, requestIp(request, config), account!),
        );
        if (output === undefined)
          send(response, route.success === 204 ? route.success : ControlApi.checkUpdate.noUpdate);
        else send(response, route.success, JSON.stringify(output));
      },
    });

    const routes = [
      api(ControlApi.signup, (input, _, ip) => auth.signup(input, ip)),
      api(ControlApi.verify, (input, _, ip) => auth.verify(input, ip)),
      api(ControlApi.login, (input, _, ip) => auth.login(input, ip)),
      api(ControlApi.logout, (_, token, _ip, account) => auth.logout(token, account)),
      api(ControlApi.me, (_, _token, _ip, account) => auth.me(account)),
      api(ControlApi.changePassword, (input, token, ip, account) =>
        auth.changePassword(token, input, ip, account),
      ),
      api(ControlApi.forgotPassword, (input, _, ip) => auth.forgotPassword(input, ip)),
      api(ControlApi.resetPassword, (input, _, ip) => auth.resetPassword(input, ip)),
      api(ControlApi.heartbeat, (input, _token, ip, account) => auth.heartbeat(account, input, ip)),
      api(ControlApi.devices, (_, _token, _ip, account) => auth.devices(account)),
      api(ControlApi.getVault, (_, _token, _ip, account) => auth.getVault(account)),
      api(ControlApi.putVault, (input, _token, _ip, account) => auth.putVault(account, input)),
      api(ControlApi.getConfig, (_, _token, _ip, account) => settings.getConfig(account)),
      api(ControlApi.liveToken, (_, _token, _ip, account) => settings.liveToken(account)),
      api(ControlApi.checkUpdate, (input, _token, _ip, account) =>
        releases.check(account, input.target, input.current_version),
      ),
    ];
    const downloadPattern = new URLPattern({ pathname: ControlApi.downloadUpdate.path });

    const serveApi = async (
      request: NodeHttp.IncomingMessage,
      response: NodeHttp.ServerResponse,
      path: string,
    ) => {
      const origin = header(request, "origin");
      response.setHeader("vary", "Origin");
      if (origin) {
        if (origin !== config.origin && !config.corsOrigins.has(origin)) {
          throw new ControlError({ code: "forbidden" });
        }
        response.setHeader("access-control-allow-origin", origin);
      }
      const method =
        request.method === "OPTIONS"
          ? header(request, "access-control-request-method")
          : request.method;
      const route = routes.find(
        (candidate) => candidate.method === method && candidate.pattern.test({ pathname: path }),
      );
      const download =
        method === ControlApi.downloadUpdate.method
          ? downloadPattern.exec({ pathname: path })
          : null;
      if (!route && !download) throw new ControlError({ code: "not_found" });
      if (request.method === "OPTIONS") {
        const headers = header(request, "access-control-request-headers")
          .toLowerCase()
          .split(",")
          .map((part) => part.trim());
        if (
          !origin ||
          headers.some((name) => name && name !== "authorization" && name !== "content-type")
        ) {
          throw new ControlError({ code: "forbidden" });
        }
        response.setHeader("access-control-allow-methods", method ?? "");
        response.setHeader("access-control-allow-headers", "Authorization, Content-Type");
        send(response, 204);
        return;
      }
      if (download) {
        const token = /^Bearer ([A-Za-z0-9_-]{43})$/i.exec(header(request, "authorization"))?.[1];
        if (!token) throw new ControlError({ code: "unauthorized" });
        const account = await run(auth.requireUser(token));
        // NTREA: Limit downloads before opening or streaming files.
        gate(response, `account:${account.id}:downloads`, 12);
        const { id } = decode(
          ControlApi.downloadUpdate.input,
          pathParams(download.pathname.groups),
        );
        const file = await run(releases.download(account, id));
        await using handle = await NodeFSP.open(file.path, "r");
        response.writeHead(200, {
          "content-type": binaryType,
          "content-length": file.size,
          "content-disposition": 'attachment; filename="' + file.filename + '"',
        });
        await NodeStreamPromises.pipeline(handle.createReadStream({ autoClose: false }), response);
        return;
      }
      const match = route?.pattern.exec({ pathname: path });
      if (!route || !match) throw new ControlError({ code: "not_found" });
      await route.run(request, response, match.pathname.groups);
    };

    const serveAdmin = async (
      request: NodeHttp.IncomingMessage,
      response: NodeHttp.ServerResponse,
      url: URL,
    ) => {
      const path = url.pathname;
      const method = request.method;
      if (method === "GET" && path === "/admin/admin.css") {
        send(response, 200, style, "text/css; charset=utf-8");
        return;
      }
      if (method === "GET" && path === "/admin/upload.js") {
        send(response, 200, uploadScript, "text/javascript; charset=utf-8");
        return;
      }
      if (method === "POST" && header(request, "origin") !== config.origin) {
        throw new ControlError({ code: "forbidden" });
      }
      if (path === "/admin/login") {
        if (method === "GET") {
          html(response, adminView.login());
          return;
        }
        if (method === "POST") {
          try {
            const fields = new URLSearchParams(await body(request, formType, 8_192, bodyTimeoutMs));
            const input = decode(ControlAdminCredentials, {
              email: fields.get("email"),
              password: fields.get("password"),
            });
            const token = await run(auth.adminLogin(input, requestIp(request, config)));
            response.setHeader("set-cookie", sessionCookie(config, token));
            redirect(response, "/admin/users");
          } catch (error) {
            if (!isControlError(error) || error.code === "internal_error") throw error;
            if (error.code === "rate_limited") response.setHeader("retry-after", "900");
            html(
              response,
              adminView.login(adminErrors[error.code] ?? "Sign-in failed."),
              statusFor[error.code],
            );
          }
          return;
        }
      }
      const token = cookieToken(request);
      const admin = await run(auth.adminSession(token)).catch((error: unknown) => {
        if (isControlError(error) && error.code === "unauthorized") return undefined;
        throw error;
      });
      if (!admin) {
        if (method !== "GET") throw new ControlError({ code: "unauthorized" });
        redirect(response, "/admin/login");
        return;
      }
      if (method === "GET") {
        const requestedPage = Number(url.searchParams.get("page"));
        const page =
          Number.isInteger(requestedPage) && requestedPage >= 0
            ? Math.min(requestedPage, 100_000)
            : 0;
        let view: string;
        switch (path) {
          case "/admin":
          case "/admin/":
            redirect(response, "/admin/users");
            return;
          case "/admin/overview":
            view = adminView.overview(
              await run(auth.users(0)),
              await run(auth.signIns(0)),
              await run(releases.list(0)),
              mail.outbox(),
            );
            break;
          case "/admin/devices":
            view = adminView.devices(await run(auth.adminDevices(page)), page);
            break;
          case "/admin/logs":
            view = adminView.logs(await run(auth.signIns(page)), page);
            break;
          case "/admin/users":
            view = adminView.users(
              await run(auth.users(page)),
              admin.csrf,
              page,
              url.searchParams.get("delete"),
            );
            break;
          case "/admin/sign-ins":
            view = adminView.signIns(await run(auth.signIns(page)), page);
            break;
          case "/admin/releases":
            view = adminView.releases(await run(releases.list(page)), admin.csrf, page);
            break;
          case "/admin/settings":
            view = adminView.settings(
              await run(settings.status()),
              mail.status(),
              admin.csrf,
              url.searchParams.get("saved") === "1",
            );
            break;
          case "/admin/outbox":
            view = adminView.outbox(mail.outbox());
            break;
          default:
            throw new ControlError({ code: "not_found" });
        }
        html(response, adminView.panel(path, admin, view));
        return;
      }
      if (method === "POST" && path === "/admin/releases/upload") {
        if (!equal(admin.csrf, header(request, "x-control-csrf")))
          throw new ControlError({ code: "forbidden" });
        // NTREA: Bound verified admin uploads and concurrent streams.
        gate(response, `admin:${admin.id}:uploads`, 4);
        const release = slots.acquire();
        if (!release) {
          response.setHeader("retry-after", "1");
          throw new ControlError({ code: "rate_limited" });
        }
        try {
          const size = Number(header(request, "content-length"));
          if (size > 512 * 1024 * 1024) throw new ControlError({ code: "too_large" });
          if (contentType(request) !== binaryType || !Number.isSafeInteger(size) || size <= 0) {
            throw new ControlError({ code: "bad_request" });
          }
          const raw = Buffer.from(header(request, "x-control-release"), "base64").toString("utf8");
          const metadata = decode(Releases.ReleaseMetadata, parseJson(raw));
          await run(
            releases.upload(token, metadata, size, (file) =>
              NodeStreamPromises.pipeline(
                request,
                NodeFS.createWriteStream(file, { flags: "wx", mode: 0o600 }),
              ),
            ),
          );
          send(response, 201);
        } finally {
          release();
        }
        return;
      }
      if (method !== "POST") throw new ControlError({ code: "not_found" });
      try {
        const fields = new URLSearchParams(await body(request, formType, 8_192, bodyTimeoutMs));
        if (!equal(admin.csrf, fields.get("csrf") ?? ""))
          throw new ControlError({ code: "forbidden" });
        await run(auth.adminSession(token));
        switch (path) {
          case "/admin/logout":
            await run(auth.adminLogout(token));
            response.setHeader("set-cookie", sessionCookie(config, ""));
            redirect(response, "/admin/login");
            return;
          case "/admin/users": {
            const { id, action } = decode(UserAction, {
              id: fields.get("id"),
              action: fields.get("action"),
            });
            await run(auth.manageUser(id, action));
            redirect(response, path);
            return;
          }
          case "/admin/releases/publish":
            await run(releases.publish(decode(Id, fields.get("id"))));
            redirect(response, "/admin/releases");
            return;
          case "/admin/releases/withdraw":
            await run(releases.withdraw(decode(Id, fields.get("id"))));
            redirect(response, "/admin/releases");
            return;
          case "/admin/settings": {
            const { action, key } = decode(SettingAction, {
              action: fields.get("action"),
              key: fields.get("key") ?? "",
            });
            if (action === "save" && !key.trim()) throw new ControlError({ code: "bad_request" });
            await run(settings.setGeminiKey(action === "clear" ? "" : key.trim()));
            redirect(response, path + "?saved=1");
            return;
          }
          default:
            throw new ControlError({ code: "not_found" });
        }
      } catch (error) {
        if (!isControlError(error) || error.code === "internal_error") throw error;
        html(
          response,
          adminView.panel(path, admin, "", adminErrors[error.code] ?? "The request failed."),
          statusFor[error.code],
        );
      }
    };

    const server = NodeHttp.createServer(
      { headersTimeout: 20_000, requestTimeout: 300_000, maxHeaderSize: 24_576 },
      (request, response) => {
        setHeaders(response, config);
        let url: URL;
        try {
          url = new URL(request.url ?? "/", config.origin);
        } catch {
          handleError(response, new ControlError({ code: "bad_request" }));
          return;
        }
        if (request.method === "GET" && url.pathname === "/healthz") {
          send(response, 200, '{"status":"ok"}');
          return;
        }
        if (request.method === "GET" && url.pathname === "/") {
          redirect(response, "/admin");
          return;
        }
        try {
          // NTREA: Bound requests by IP before dispatch or body reads.
          gate(response, `ip:${requestIp(request, config)}`, 600);
        } catch (error) {
          handleError(response, error);
          return;
        }
        const handle = url.pathname.startsWith("/v1/")
          ? serveApi(request, response, url.pathname)
          : serveAdmin(request, response, url);
        void handle.catch((error: unknown) => handleError(response, error));
      },
    );
    return {
      server,
      listen: (port = config.port) =>
        new Promise<void>((resolve, reject) => {
          server.once("error", reject);
          server.listen(port, config.host, () => {
            server.off("error", reject);
            resolve();
          });
        }),
      close: async () => {
        try {
          if (server.listening) {
            await new Promise<void>((resolve, reject) =>
              server.close((error) => (error ? reject(error) : resolve())),
            );
          }
        } finally {
          await runtime.dispose();
        }
      },
    };
  } catch (error) {
    await runtime.dispose();
    throw error;
  }
}
