// @effect-diagnostics-next-line nodeBuiltinImport:off -- The Control protocol requires scrypt and AES-GCM.
import * as NodeCrypto from "node:crypto";
import { ControlAuthKdf, type ControlVaultWrap } from "@ocean/contracts/control";

type Wrap = typeof ControlVaultWrap.Type;
const nonceBytes = 12;
const tagBytes = 16;

function derive(password: string, salt: Buffer, kdf: Wrap["kdf"]): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const done = (error: Error | null, key: Buffer) => (error ? reject(error) : resolve(key));
    if (kdf.algorithm === "scrypt") {
      NodeCrypto.scrypt(
        password,
        salt,
        32,
        { N: kdf.n, r: kdf.r, p: kdf.p, maxmem: 300 * 1024 * 1024 },
        done,
      );
    } else {
      NodeCrypto.argon2(
        "argon2id",
        {
          message: Buffer.from(password),
          nonce: salt,
          memory: kdf.memoryKiB,
          passes: kdf.iterations,
          parallelism: kdf.parallelism,
          tagLength: 32,
        },
        done,
      );
    }
  });
}

export async function authCredential(email: string, password: string): Promise<string> {
  const salt = NodeCrypto.createHash("sha256")
    .update(ControlAuthKdf.saltPrefix + email.toLowerCase())
    .digest();
  const key = await derive(password, salt, ControlAuthKdf);
  try {
    return key.toString("base64url");
  } finally {
    key.fill(0);
  }
}

export function seal(key: Buffer, data: Buffer) {
  const iv = NodeCrypto.randomBytes(nonceBytes);
  const cipher = NodeCrypto.createCipheriv("aes-256-gcm", key, iv);
  const ciphertext = Buffer.concat([cipher.update(data), cipher.final(), cipher.getAuthTag()]);
  return { iv: iv.toString("base64url"), ciphertext: ciphertext.toString("base64url") };
}

export function open(key: Buffer, iv: string, ciphertext: string) {
  const encrypted = Buffer.from(ciphertext, "base64url");
  const nonce = Buffer.from(iv, "base64url");
  // An IV must be exactly one nonce and an AES-GCM payload carries at least its auth tag.
  if (nonce.length !== nonceBytes || encrypted.length < tagBytes + 1) {
    throw new Error("Malformed sealed value");
  }
  const decipher = NodeCrypto.createDecipheriv("aes-256-gcm", key, nonce);
  decipher.setAuthTag(encrypted.subarray(-tagBytes));
  return Buffer.concat([decipher.update(encrypted.subarray(0, -tagBytes)), decipher.final()]);
}

export async function wrapKey(key: Buffer, password: string): Promise<Wrap> {
  const salt = NodeCrypto.randomBytes(16);
  const kdf = { algorithm: "scrypt", n: 65_536, r: 8, p: 1 } as const;
  const wrappingKey = await derive(password, salt, kdf);
  try {
    const { iv, ciphertext } = seal(wrappingKey, key);
    return { salt: salt.toString("base64url"), kdf, wrappedKey: iv + ciphertext };
  } finally {
    wrappingKey.fill(0);
  }
}

export async function unwrapKey(wrap: Wrap, password: string): Promise<Buffer> {
  const wrappingKey = await derive(password, Buffer.from(wrap.salt, "base64url"), wrap.kdf);
  try {
    return open(wrappingKey, wrap.wrappedKey.slice(0, 16), wrap.wrappedKey.slice(16));
  } finally {
    wrappingKey.fill(0);
  }
}
