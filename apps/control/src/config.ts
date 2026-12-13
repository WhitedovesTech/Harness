// @effect-diagnostics-next-line nodeBuiltinImport:off -- Resolve the CLI data directory before constructing service layers.
import * as NodePath from "node:path";
import { ControlEmail, ControlPassword } from "@ocean/contracts/control";
import * as Schema from "effect/Schema";
import { parsePublicKey } from "./updateSignature.ts";

const isEmail = Schema.is(ControlEmail);
const isPassword = Schema.is(ControlPassword);

export function loadConfig(env: NodeJS.ProcessEnv) {
  // NTREA: reject a misconfigured verification key at startup.
  const updaterPublicKey = env.CONTROL_UPDATER_PUBLIC_KEY || undefined;
  if (updaterPublicKey) {
    try {
      parsePublicKey(updaterPublicKey);
    } catch {
      throw new Error("CONTROL_UPDATER_PUBLIC_KEY must be a valid Tauri public key.");
    }
  }
  const port = Number(env.CONTROL_PORT ?? "4100");
  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    throw new Error("CONTROL_PORT must be a port number.");
  }
  const origin = URL.parse(env.CONTROL_ORIGIN ?? "http://127.0.0.1:" + port);
  if (
    !origin ||
    origin.username ||
    origin.password ||
    origin.pathname !== "/" ||
    origin.search ||
    origin.hash ||
    (origin.protocol !== "https:" &&
      !(
        origin.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(origin.hostname)
      ))
  ) {
    throw new Error("CONTROL_ORIGIN must be an HTTPS origin or a loopback HTTP origin.");
  }
  const master = env.CONTROL_MASTER_KEY ?? "";
  const masterKey = Buffer.from(master, "base64url");
  if (masterKey.length !== 32 || masterKey.toString("base64url") !== master) {
    throw new Error("CONTROL_MASTER_KEY must be a 32-byte unpadded base64url key.");
  }
  const email = env.ADMIN_EMAIL?.trim().toLowerCase() || undefined;
  const password = env.ADMIN_PASSWORD || undefined;
  if (
    (email !== undefined || password !== undefined) &&
    (!isEmail(email) || !isPassword(password))
  ) {
    throw new Error(
      "Supply ADMIN_EMAIL and ADMIN_PASSWORD together (password at least 12 characters).",
    );
  }
  const corsOrigins = new Set(
    (env.CONTROL_CORS_ORIGINS ?? "")
      .split(",")
      .map((value) => value.trim())
      .filter(Boolean),
  );
  for (const allowed of corsOrigins) {
    const url = URL.parse(allowed);
    if (!url || url.origin !== allowed || !["https:", "http:"].includes(url.protocol)) {
      throw new Error("CONTROL_CORS_ORIGINS must contain exact HTTP(S) origins.");
    }
  }
  const smtpUrl = env.SMTP_URL ? URL.parse(env.SMTP_URL) : null;
  if (
    env.SMTP_URL &&
    (!smtpUrl || !["smtp:", "smtps:"].includes(smtpUrl.protocol) || !env.SMTP_FROM)
  ) {
    throw new Error("SMTP requires an smtp:// or smtps:// URL and SMTP_FROM.");
  }
  if (!smtpUrl && origin.protocol === "https:" && env.CONTROL_DEV_MAIL !== "1") {
    throw new Error("Configure SMTP for HTTPS deployments or explicitly set CONTROL_DEV_MAIL=1.");
  }
  return {
    port,
    host: env.CONTROL_HOST ?? "127.0.0.1",
    origin: origin.origin,
    secure: origin.protocol === "https:",
    masterKey,
    updaterPublicKey,
    admin: email && password ? { email, password } : undefined,
    dataDir: NodePath.resolve(env.CONTROL_DATA_DIR ?? "data"),
    trustProxy: env.CONTROL_TRUST_PROXY === "1",
    corsOrigins,
    smtp: smtpUrl && env.SMTP_FROM ? { url: smtpUrl, from: env.SMTP_FROM } : undefined,
  };
}

export type ControlConfig = ReturnType<typeof loadConfig>;
