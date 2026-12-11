// @effect-diagnostics-next-line nodeBuiltinImport:off -- OpenSSL provides scrypt, synchronous HMAC, and AES-GCM.
import * as NodeCrypto from "node:crypto";
import { ControlError } from "./errors.ts";

const passwordOptions = { N: 131_072, r: 8, p: 1, maxmem: 160 * 1024 * 1024 };
const dummyPassword = "00000000000000000000000000000000:" + "0".repeat(64);

export const newId = () => NodeCrypto.randomUUID();
export const sixDigitCode = () => String(NodeCrypto.randomInt(1_000_000)).padStart(6, "0");
export const newToken = () => NodeCrypto.randomBytes(32).toString("base64url");
export const tokenHash = (token: string) =>
  NodeCrypto.createHash("sha256").update(token).digest("hex");
export const equal = (left: string, right: string) => {
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  return a.length === b.length && NodeCrypto.timingSafeEqual(a, b);
};

// Runs at most `concurrency` tasks at once and queues up to `queueLimit` more in arrival order.
// Beyond that the caller is turned away, so a burst waits briefly instead of failing outright
// while memory stays bounded (each scrypt holds ~128 MiB).
export function makeLimiter(concurrency: number, queueLimit: number) {
  let running = 0;
  const waiting: Array<() => void> = [];
  const release = () => {
    const next = waiting.shift();
    if (next) next();
    else running -= 1;
  };
  return async <A>(task: () => Promise<A>): Promise<A> => {
    if (running < concurrency) running += 1;
    else if (waiting.length >= queueLimit) throw new ControlError({ code: "rate_limited" });
    else await new Promise<void>((resolve) => waiting.push(resolve));
    try {
      return await task();
    } finally {
      release();
    }
  };
}

export function makePasswordHasher(
  limits = { concurrency: 2, queueLimit: 32 },
  cost = passwordOptions,
) {
  const limited = makeLimiter(limits.concurrency, limits.queueLimit);
  const derive = (password: string, salt: string) =>
    limited(async () => {
      const derived = await new Promise<Buffer>((resolve, reject) => {
        NodeCrypto.scrypt(password, Buffer.from(salt, "hex"), 32, cost, (error, key) => {
          if (error) reject(error);
          else resolve(key);
        });
      });
      return derived.toString("hex");
    });
  return {
    hash: async (password: string) => {
      const salt = NodeCrypto.randomBytes(16).toString("hex");
      return salt + ":" + (await derive(password, salt));
    },
    matches: async (password: string, hash: string | null | undefined) => {
      const [salt = "", value = ""] = (hash ?? dummyPassword).split(":");
      const actual = await derive(password, salt);
      return hash != null && equal(actual, value);
    },
  };
}

export function makeCrypto(masterKey: Buffer) {
  const key = (name: string) =>
    NodeCrypto.createHmac("sha256", masterKey)
      .update("ocean/control/" + name)
      .digest();
  const hmacKey = key("auth/v1");
  const configKey = key("gemini-live/v1");
  const ivBytes = 12;
  const tagBytes = 16;
  return {
    hmac: (scope: string, ...parts: string[]) =>
      NodeCrypto.createHmac("sha256", hmacKey)
        .update(JSON.stringify([scope, ...parts]))
        .digest("hex"),
    encryptConfig: (value: string) => {
      const iv = NodeCrypto.randomBytes(ivBytes);
      const cipher = NodeCrypto.createCipheriv("aes-256-gcm", configKey, iv);
      const encrypted = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
      return Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString("base64url");
    },
    decryptConfig: (value: string) => {
      const bytes = Buffer.from(value, "base64url");
      // A stored value carries one IV, one auth tag, and at least one byte of ciphertext.
      if (bytes.length < ivBytes + tagBytes + 1) {
        throw new ControlError({ code: "internal_error" });
      }
      const decipher = NodeCrypto.createDecipheriv(
        "aes-256-gcm",
        configKey,
        bytes.subarray(0, ivBytes),
      );
      decipher.setAuthTag(bytes.subarray(ivBytes, ivBytes + tagBytes));
      return Buffer.concat([
        decipher.update(bytes.subarray(ivBytes + tagBytes)),
        decipher.final(),
      ]).toString("utf8");
    },
  };
}
