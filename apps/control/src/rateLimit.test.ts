import { expect, it } from "vite-plus/test";
import { createRateLimiter, createUploadSlots } from "./rateLimit.ts";

it("limits windows, reports retry time, and prunes expired keys when full", () => {
  let now = 0;
  const limiter = createRateLimiter(() => now, 2);
  expect(limiter.take("a", 1, 2500)).toEqual({ ok: true });
  expect(limiter.take("a", 1, 2500)).toEqual({ ok: false, retryAfterSeconds: 3 });
  expect(limiter.take("b", 1, 5000)).toEqual({ ok: true });
  expect(limiter.take("c", 1, 1000)).toEqual({ ok: false, retryAfterSeconds: 3 });
  now = 2500;
  expect(limiter.take("c", 1, 1000)).toEqual({ ok: true });
  now = 5000;
  expect(limiter.take("a", 1, 2500)).toEqual({ ok: true });
});

it("limits concurrent uploads and release is idempotent", () => {
  const slots = createUploadSlots();
  const first = slots.acquire();
  const second = slots.acquire();
  expect(first).not.toBeNull();
  expect(second).not.toBeNull();
  expect(slots.acquire()).toBeNull();
  first?.();
  first?.();
  const third = slots.acquire();
  expect(third).not.toBeNull();
  expect(slots.acquire()).toBeNull();
  second?.();
  third?.();
  expect(slots.acquire()).not.toBeNull();
});
