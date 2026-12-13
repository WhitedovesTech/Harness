export function createRateLimiter(
  clock: () => number = () => performance.now(),
  capacity = 50_000,
) {
  const windows = new Map<string, { count: number; expires: number }>();
  return {
    take(key: string, limit: number, windowMs: number) {
      const now = clock();
      let window = windows.get(key);
      if (window && window.expires <= now) {
        windows.delete(key);
        window = undefined;
      }
      if (!window) {
        if (windows.size >= capacity) {
          for (const [entry, value] of windows) {
            if (value.expires <= now) windows.delete(entry);
          }
        }
        if (windows.size >= capacity) {
          let earliest = Infinity;
          for (const value of windows.values()) earliest = Math.min(earliest, value.expires);
          return {
            ok: false as const,
            retryAfterSeconds: Math.max(1, Math.ceil((earliest - now) / 1000)),
          };
        }
        window = { count: 0, expires: now + windowMs };
        windows.set(key, window);
      }
      if (window.count >= limit) {
        return {
          ok: false as const,
          retryAfterSeconds: Math.max(1, Math.ceil((window.expires - now) / 1000)),
        };
      }
      window.count++;
      return { ok: true as const };
    },
  };
}

export function createUploadSlots() {
  let active = 0;
  return {
    acquire() {
      if (active >= 2) return null;
      active++;
      let released = false;
      return () => {
        if (!released) {
          released = true;
          active--;
        }
      };
    },
  };
}
