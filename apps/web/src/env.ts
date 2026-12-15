export function isTauri(): boolean {
  return (
    typeof window !== "undefined" &&
    (window as Window & { readonly __OCEAN_TAURI__?: boolean }).__OCEAN_TAURI__ === true
  );
}

/** True when running inside the native Ocean desktop shell (Tauri). */
export function isDesktopApp(): boolean {
  return isTauri();
}
