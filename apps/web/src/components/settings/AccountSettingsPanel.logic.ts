const FRIENDLY_OS_LABELS: Readonly<Record<string, string>> = {
  win32: "Windows",
  darwin: "macOS",
  linux: "Linux",
  ios: "iOS",
  android: "Android",
};

/** Maps raw host platform strings to product names; keeps detailed OS versions as sent. */
export function deviceOsLabel(os: string): string {
  return FRIENDLY_OS_LABELS[os.trim().toLowerCase()] ?? os;
}
