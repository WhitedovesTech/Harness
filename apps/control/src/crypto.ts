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

export function makePasswordHasher() {
  let running = 0;
  const derive = async (password: string, salt: string) => {
    if (running >= 2) throw new ControlError({ code: "rate_limited" });
    running += 1;
    try {
      const derived = await new Promise<Buffer>((resolve, reject) => {
        NodeCrypto.scrypt(password, Buffer.from(salt, "hex"), 32, passwordOptions, (error, key) => {
          if (error) reject(error);
          else resolve(key);
        });
      });
      return derived.toString("hex");
    } finally {
      running -= 1;
    }
  };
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
  return {
    hmac: (scope: string, ...parts: string[]) =>
      NodeCrypto.createHmac("sha256", hmacKey)
        .update(JSON.stringify([scope, ...parts]))
        .digest("hex"),
    encryptConfig: (value: string) => {
      const iv = NodeCrypto.randomBytes(12);
      const cipher = NodeCrypto.createCipheriv("aes-256-gcm", configKey, iv);
      const encrypted = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
      return Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString("base64url");
    },
    decryptConfig: (value: string) => {
      const bytes = Buffer.from(value, "base64url");
      const decipher = NodeCrypto.createDecipheriv("aes-256-gcm", configKey, bytes.subarray(0, 12));
      decipher.setAuthTag(bytes.subarray(12, 28));
      return Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString(
        "utf8",
      );
    },
  };
}
