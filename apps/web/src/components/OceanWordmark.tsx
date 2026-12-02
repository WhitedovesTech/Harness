import type { SVGProps } from "react";

/** Minimal monochrome curling Ocean wave crest mark rendered in currentColor. */
export function OceanWordmark(props: SVGProps<SVGSVGElement>) {
  return (
    <svg {...props} viewBox="0 0 64 64" fill="none" xmlns="http://www.w3.org/2000/svg">
      <path
        d="M22.8 10.6 C34.8 6.4 48.4 13.0 52.2 25.4 C55.0 34.8 51.8 45.0 43.4 51.4 C48.4 43.8 49.8 34.2 47.0 26.0 C43.4 15.8 33.0 11.8 24.4 15.4 C22.8 16.0 21.4 15.6 20.8 14.4 C20.1 13.0 21.0 11.3 22.8 10.6 Z"
        fill="currentColor"
        fillOpacity="0.94"
      />
      <path
        d="M21.4 20.2 C31.0 15.2 43.0 19.8 46.0 30.4 C49.0 41.2 42.4 53.2 30.2 56.0 C21.4 58.0 13.0 54.6 8.2 48.0 C15.6 51.4 24.4 51.2 31.4 46.6 C38.6 41.8 41.6 33.2 38.0 27.0 C35.0 21.8 28.4 22.2 24.2 24.8 C21.0 26.8 17.2 25.6 17.0 22.6 C16.9 21.2 18.8 21.6 21.4 20.2 Z"
        fill="currentColor"
      />
      <path
        d="M27.6 29.2 C33.2 28.8 38.0 33.0 38.2 39.0 C38.4 44.6 34.4 49.6 28.6 51.6 C32.8 47.6 34.6 42.8 33.6 38.2 C32.6 34.4 29.8 32.4 27.0 32.4 C25.5 32.4 25.2 29.4 27.6 29.2 Z"
        fill="currentColor"
        fillOpacity="0.72"
      />
    </svg>
  );
}
