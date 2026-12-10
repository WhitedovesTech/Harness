export function resolveContextLevel(
  level: "auto" | "lean" | "guided",
  providerDriverKind: string,
  model: string,
): "lean" | "guided" {
  if (level !== "auto") return level;
  const driver = providerDriverKind.toLowerCase();
  const name = model.toLowerCase();
  if (driver === "api" || /haiku|luna/.test(name)) return "guided";
  if (driver.startsWith("claude") && /opus|fable/.test(name)) return "lean";
  if (driver === "codex" && /sol|terra/.test(name)) return "lean";
  return "guided";
}
