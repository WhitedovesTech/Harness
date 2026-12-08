// Preload installs desktopBridge before web code runs, so module-load detection is reliable.
export const isElectron = typeof window !== "undefined" && window.desktopBridge !== undefined;

export function isTauri(): boolean {
  return (
    typeof window !== "undefined" &&
    (window as Window & { readonly __OCEAN_TAURI__?: boolean }).__OCEAN_TAURI__ === true
  );
}

/** True when running inside any native Ocean desktop shell (Electron or Tauri). */
export function isDesktopApp(): boolean {
  return isElectron || isTauri();
}
