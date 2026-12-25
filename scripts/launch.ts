// A local desktop needs no password or shared account infrastructure.
export const desktopDefaults = [
  "chat",
  "ai",
  "code",
  "settings",
  "claude",
  "codex",
  "antigravity",
  "mcp",
];

// The v2 migration and integration fixtures also exercise the optional plugins.
export const launch = ["agent-proxy", "basic-auth", ...desktopDefaults, "ai-profiles"];
