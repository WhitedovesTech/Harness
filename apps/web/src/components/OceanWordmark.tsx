import type { SVGProps } from "react";

/** Minimal curling Ocean wave crest mark rendered in currentColor. */
export function OceanWordmark(props: SVGProps<SVGSVGElement>) {
  return (
    <svg {...props} viewBox="0 0 64 64" fill="none" xmlns="http://www.w3.org/2000/svg">
      <path
        d="M23.5 11.5 C34.5 7.5 47.5 13.5 51.5 25.5 C54.5 34.5 51.5 44.5 43.5 50.8 C48.2 43.5 49.5 34.2 46.8 26.2 C43.2 16.5 33.2 12.6 24.8 16.2 C23.4 16.8 22.0 16.4 21.3 15.2 C20.6 13.8 21.5 12.2 23.5 11.5 Z"
        fill="currentColor"
        fillOpacity="0.95"
      />
      <path
        d="M22.0 21.0 C31.2 16.2 42.6 20.6 45.6 30.8 C48.6 41.2 42.2 52.8 30.5 55.6 C22.0 57.6 13.8 54.4 8.8 48.2 C16.0 51.4 24.4 51.2 31.2 46.8 C38.2 42.2 41.2 33.6 37.8 27.6 C34.8 22.4 28.4 22.8 24.4 25.4 C21.2 27.4 17.6 26.2 17.4 23.2 C17.2 21.8 19.2 22.4 22.0 21.0 Z"
        fill="currentColor"
      />
      <path
        d="M27.8 29.8 C33.0 29.4 37.6 33.4 37.8 39.2 C38.0 44.6 34.2 49.4 28.6 51.4 C32.6 47.6 34.4 42.8 33.4 38.4 C32.5 34.8 29.8 32.8 27.2 32.8 C25.8 32.8 25.4 30.0 27.8 29.8 Z"
        fill="currentColor"
        fillOpacity="0.78"
      />
    </svg>
  );
}
