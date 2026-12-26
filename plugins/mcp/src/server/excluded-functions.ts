// Public function metadata does not identify sign-in providers. Add new sign-in plugins here.
const excludedPlugins: ReadonlySet<string> = new Set([
  "auth", // Host sign-in and account operations are for the member.
  "basic-auth", // No longer shipped, but a server may still have it installed.
  "settings", // Plugin settings are the person's to change.
  "sandbox", // Execution and cancellation require a direct user request.
  "agent-proxy", // Provider subscription management and credential leases belong in the app.
  "ai-profiles", // Profile settings control credentials and how an agent is launched.
  "claude", // Agent vendor plugins expose sign-in and client setup for the app, not LLM tools.
  "codex", // Agent vendor plugins expose sign-in and client setup for the app, not LLM tools.
  "antigravity", // Agent vendor plugins expose sign-in and client setup for the app, not LLM tools.
]);

export const crossThreadQueries: ReadonlySet<string> = new Set([
  "chat/threads:list",
  "chat/threads:recentFolders",
  "ai/threads:statuses",
  "code/worktree-data:otherLocations",
  "code/worktree-data:pending",
  "code-sync/versions:heads",
]);

// Reserve these namespaces for sign-in and device services, even when a
// provider supplies a tool mark or an mcpSource contribution.
export function excludedPlugin(plugin: string): boolean {
  return excludedPlugins.has(plugin);
}
