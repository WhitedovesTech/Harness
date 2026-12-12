export function parseMcpEnvironment(value: string): Record<string, string> | null {
  const entries = value
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
  const parsed: Record<string, string> = {};
  for (const line of entries) {
    const separator = line.indexOf("=");
    if (separator <= 0) return null;
    parsed[line.slice(0, separator).trim()] = line.slice(separator + 1);
    if (!line.slice(0, separator).trim()) return null;
  }
  return parsed;
}
