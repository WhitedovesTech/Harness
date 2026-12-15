import { expect, test } from "vite-plus/test";
import { makeCrypto, makeLimiter, makePasswordHasher } from "./crypto.ts";
import { ControlError } from "./errors.ts";

const gate = () => {
  let open!: () => void;
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { open, opened };
};

test("limiter runs a bounded number at once, queues in order, and rejects overflow", async () => {
  const limit = makeLimiter(2, 2);
  const release = gate();
  let active = 0;
  let peak = 0;
  const order: number[] = [];
  const task = (id: number) => async () => {
    active += 1;
    peak = Math.max(peak, active);
    order.push(id);
    await release.opened;
    active -= 1;
    return id;
  };
  const accepted = [1, 2, 3, 4].map((id) => limit(task(id)));
  await expect(limit(task(5))).rejects.toMatchObject({ code: "rate_limited" });
  release.open();
  expect(await Promise.all(accepted)).toEqual([1, 2, 3, 4]);
  expect(peak).toBe(2);
  expect(order).toEqual([1, 2, 3, 4]);
  expect(await limit(async () => "free again")).toBe("free again");
});

test("limiter frees its slot when a task throws", async () => {
  const limit = makeLimiter(1, 0);
  await expect(
    limit(async () => {
      throw new Error("boom");
    }),
  ).rejects.toThrow("boom");
  expect(await limit(async () => "ok")).toBe("ok");
});

test("password hashing queues a burst instead of rejecting it", async () => {
  const passwords = makePasswordHasher(
    { concurrency: 2, queueLimit: 8 },
    { N: 1_024, r: 8, p: 1, maxmem: 8 * 1024 * 1024 },
  );
  const hashes = await Promise.all(
    Array.from({ length: 10 }, (_, index) => passwords.hash("password-" + index)),
  );
  expect(new Set(hashes).size).toBe(10);
  expect(await passwords.matches("password-3", hashes[3])).toBe(true);
  expect(await passwords.matches("wrong", hashes[3])).toBe(false);
  expect(await passwords.matches("anything", null)).toBe(false);
});

test("password hashing turns away only what exceeds the queue", async () => {
  const passwords = makePasswordHasher(
    { concurrency: 1, queueLimit: 1 },
    { N: 1_024, r: 8, p: 1, maxmem: 8 * 1024 * 1024 },
  );
  const results = await Promise.allSettled([
    passwords.hash("a"),
    passwords.hash("b"),
    passwords.hash("c"),
  ]);
  expect(results.map((result) => result.status)).toEqual(["fulfilled", "fulfilled", "rejected"]);
});

test("encrypted settings round-trip and reject truncated stored values", () => {
  const crypto = makeCrypto(Buffer.alloc(32, 7));
  const sealed = crypto.encryptConfig("a-gemini-live-key");
  expect(crypto.decryptConfig(sealed)).toBe("a-gemini-live-key");
  for (const value of ["", "AAAA", Buffer.alloc(28).toString("base64url")]) {
    expect(() => crypto.decryptConfig(value)).toThrow(ControlError);
    try {
      crypto.decryptConfig(value);
    } catch (error) {
      expect(error).toMatchObject({ _tag: "ControlError", code: "internal_error" });
    }
  }
});
