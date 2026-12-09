// Shared by the `_chat` layout's React.lazy and intent/idle prefetches, so every caller warms
// the same chunk instead of racing separate imports. A failed preload clears the cache so the
// lazy component (and the chunk-reload guard) can retry it fresh.
let preloadPromise: Promise<typeof import("./ThreadRouteView")> | null = null;

export function preloadThreadRouteView() {
  if (preloadPromise === null) {
    preloadPromise = import("./ThreadRouteView").catch((error: unknown) => {
      preloadPromise = null;
      throw error;
    });
  }
  return preloadPromise;
}
