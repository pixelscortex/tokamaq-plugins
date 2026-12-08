const excludedPlugins: ReadonlySet<string> = new Set([
  "auth", // Host sign-in and account operations are for the member.
  "basic-auth", // Credentials and member sign-in belong in the app.
  "mcp", // An agent must not change its own tools or read their configuration.
  "agent-proxy", // Provider subscription management and credential leases belong in the app.
  "ai-profiles", // Profile settings control credentials and how an agent is launched.
]);

const excludedModules: ReadonlySet<string> = new Set([
  "ai/agents", // Agent setup and sign-in instructions are for the window.
  "ai/run", // Only the app starts, steers, stops and answers questions for a running turn.
  "ai/turns", // The turn controller owns its queue, state and logs.
  "ai/liveness", // Only the turn controller sends heartbeats and releases the turn.
  "ai/working", // Only the window can list or stop the turns it owns.
]);

const excludedFunctions: ReadonlySet<string> = new Set([
  "chat/threads:remove", // Deletes a chat thread and schedules associated cleanup.
  "chat/threads:removeLocal", // Deletes a chat thread and may remove its worktree.
  "code/worktrees:cleanupPending", // Removes worktrees waiting for cleanup.
]);

// Core member, device and plugin administration are reserved host operations,
// outside the plugin function catalog.
export function excludedFunction(plugin: string, module: string, qualifiedName: string): boolean {
  return (
    excludedPlugins.has(plugin) ||
    excludedModules.has(`${plugin}/${module}`) ||
    excludedFunctions.has(qualifiedName)
  );
}
