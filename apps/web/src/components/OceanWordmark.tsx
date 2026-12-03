import type { SVGProps } from "react";

/** Minimal monochrome curling Ocean wave crest mark rendered in currentColor. */
export function OceanWordmark(props: SVGProps<SVGSVGElement>) {
  return (
    <svg
      {...props}
      viewBox="0 0 256 256"
      fill="none"
      shapeRendering="geometricPrecision"
      xmlns="http://www.w3.org/2000/svg"
    >
      <path
        d="M94.0 46.0 C138.0 24.0 194.0 46.0 212.0 96.0 C225.0 132.0 215.0 174.0 184.0 202.0 C178.0 207.5 172.0 211.5 166.5 214.0 C188.0 189.0 200.0 156.0 196.0 120.0 C191.0 78.0 156.0 52.0 114.0 58.0 C104.0 59.5 96.0 62.5 89.5 65.5 C85.0 67.5 79.5 65.0 79.0 60.0 C78.5 54.0 84.5 50.5 94.0 46.0 Z"
        fill="currentColor"
        fillOpacity="0.92"
      />
      <path
        d="M86.0 82.0 C122.0 58.0 174.0 68.0 190.0 112.0 C206.0 156.0 180.0 208.0 130.0 222.0 C90.0 233.0 50.0 218.0 26.0 190.0 C48.0 202.0 76.0 206.0 104.0 197.0 C138.0 186.0 160.0 156.0 154.0 126.0 C148.5 100.0 124.0 94.0 102.0 106.0 C91.0 112.0 78.0 112.0 72.0 103.5 C66.0 95.0 72.0 91.0 86.0 82.0 Z"
        fill="currentColor"
      />
      <path
        d="M106.0 118.0 C128.0 112.0 150.0 126.0 152.0 150.0 C154.0 172.0 140.0 194.0 118.0 205.0 C134.0 189.0 140.0 170.0 136.0 152.0 C132.0 134.0 118.0 126.0 104.0 129.0 C98.5 130.0 95.5 126.5 97.5 122.5 C99.0 119.5 101.5 119.2 106.0 118.0 Z"
        fill="currentColor"
        fillOpacity="0.72"
      />
    </svg>
  );
}
