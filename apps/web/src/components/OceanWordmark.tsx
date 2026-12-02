import type { SVGProps } from "react";

/** Minimal Ocean wave mark rendered in currentColor. */
export function OceanWordmark(props: SVGProps<SVGSVGElement>) {
  return (
    <svg {...props} viewBox="0 0 64 64" fill="none" xmlns="http://www.w3.org/2000/svg">
      <path d="M19 30 A13 13 0 0 1 45 30 Z" fill="currentColor" fillOpacity="0.35" />
      <path
        d="M10 33 Q21 27 32 33 T54 33 L54 38 Q43 32 32 38 T10 38 Z"
        fill="currentColor"
      />
      <path
        d="M10 41 Q21 36 32 41 T54 41 L54 46 Q43 41 32 46 T10 46 Z"
        fill="currentColor"
        fillOpacity="0.82"
      />
      <path
        d="M10 49 Q21 44 32 49 T54 49 L54 54 Q43 49 32 54 T10 54 Z"
        fill="currentColor"
        fillOpacity="0.62"
      />
    </svg>
  );
}
