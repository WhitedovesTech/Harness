import { expect, it } from "vite-plus/test";
import { authCredential, open, seal, unwrapKey, wrapKey } from "./crypto.ts";

it("unwraps the Vault with its password and rejects a different account's key", async () => {
  const key = Buffer.alloc(32, 1);
  const wrap = await wrapKey(key, "a passphrase for testing");
  const unwrapped = await unwrapKey(wrap, "a passphrase for testing");
  expect(unwrapped).toEqual(key);
  await expect(unwrapKey(wrap, "a different password")).rejects.toThrow();
  const sealed = seal(key, Buffer.from('{"API_TOKEN":"test value"}'));
  expect(open(unwrapped, sealed.iv, sealed.ciphertext).toString()).toBe(
    '{"API_TOKEN":"test value"}',
  );
  expect(() => open(Buffer.alloc(32, 2), sealed.iv, sealed.ciphertext)).toThrow();
});

it("separates the Control credential by normalized account email", async () => {
  const password = "a passphrase for testing";
  const credential = await authCredential("first@example.test", password);
  expect(await authCredential("First@example.test", password)).toBe(credential);
  expect(await authCredential("second@example.test", password)).not.toBe(credential);
  const vaultKey = Buffer.from(credential, "base64url");
  const wrap = await wrapKey(Buffer.alloc(32, 1), password);
  expect(() => open(vaultKey, wrap.wrappedKey.slice(0, 16), wrap.wrappedKey.slice(16))).toThrow();
});

it("rejects truncated sealed values before slicing them", () => {
  const key = Buffer.alloc(32, 3);
  const sealed = seal(key, Buffer.from("vault payload"));
  expect(() => open(key, sealed.iv, "")).toThrow("Malformed sealed value");
  expect(() => open(key, sealed.iv, Buffer.alloc(15).toString("base64url"))).toThrow(
    "Malformed sealed value",
  );
  expect(() => open(key, "", sealed.ciphertext)).toThrow("Malformed sealed value");
  expect(() => open(key, Buffer.alloc(11).toString("base64url"), sealed.ciphertext)).toThrow(
    "Malformed sealed value",
  );
  expect(open(key, sealed.iv, sealed.ciphertext).toString()).toBe("vault payload");
});
