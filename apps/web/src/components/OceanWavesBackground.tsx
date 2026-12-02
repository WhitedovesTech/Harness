/**
 * Minimal pixel-art Ocean Waves background watermark for the main chat canvas,
 * inspired by DeepSeek's subtle centered background silhouette.
 */
export function OceanWavesBackground() {
  return (
    <div
      aria-hidden="true"
      data-ocean-waves-bg="true"
      className="pointer-events-none select-none absolute inset-0 z-0 flex items-center justify-center overflow-hidden text-foreground/[0.045] dark:text-foreground/[0.06]"
    >
      <svg
        viewBox="0 0 48 24"
        shapeRendering="crispEdges"
        className="h-auto w-[min(360px,52vw)]"
        fill="currentColor"
      >
        {/* Minimal pixel horizon arc */}
        <rect x="20" y="3" width="8" height="1" opacity="0.45" />
        <rect x="18" y="4" width="12" height="1" opacity="0.4" />
        <rect x="17" y="5" width="14" height="1" opacity="0.35" />
        <rect x="16" y="6" width="16" height="1" opacity="0.3" />

        {/* Row 1: upper cresting pixel wave */}
        <rect x="4" y="9" width="6" height="2" />
        <rect x="10" y="8" width="6" height="2" />
        <rect x="16" y="9" width="4" height="2" />
        <rect x="20" y="10" width="8" height="2" />
        <rect x="28" y="9" width="4" height="2" />
        <rect x="32" y="8" width="6" height="2" />
        <rect x="38" y="9" width="6" height="2" />

        {/* Row 2: middle pixel wave */}
        <rect x="2" y="13" width="6" height="2" opacity="0.82" />
        <rect x="8" y="14" width="8" height="2" opacity="0.82" />
        <rect x="16" y="13" width="6" height="2" opacity="0.82" />
        <rect x="22" y="12" width="6" height="2" opacity="0.82" />
        <rect x="28" y="13" width="6" height="2" opacity="0.82" />
        <rect x="34" y="14" width="8" height="2" opacity="0.82" />
        <rect x="42" y="13" width="4" height="2" opacity="0.82" />

        {/* Row 3: lower deep pixel swell */}
        <rect x="6" y="17" width="8" height="2" opacity="0.58" />
        <rect x="14" y="18" width="6" height="2" opacity="0.58" />
        <rect x="20" y="17" width="8" height="2" opacity="0.58" />
        <rect x="28" y="18" width="6" height="2" opacity="0.58" />
        <rect x="34" y="17" width="8" height="2" opacity="0.58" />
      </svg>
    </div>
  );
}
