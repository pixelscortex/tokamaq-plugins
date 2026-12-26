import type { PublicFunction } from "./core";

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

const excludedModules: ReadonlySet<string> = new Set([
  "brainstorm/board",
  "ai/agents", // Agent setup and sign-in instructions are for the window.
  "ai/managed", // Managed client homes, downloads and choices belong to the app.
  "ai/run", // Only the app starts, steers, stops and answers questions for a running turn.
  "ai/turns", // The turn controller owns its queue, state and logs.
  "ai/liveness", // Only the turn controller sends heartbeats and releases the turn.
  "ai/working", // Only the window can list or stop the turns it owns.
]);

const excludedFunctions: ReadonlySet<string> = new Set([
  "ai/choices:rememberModel",
  "ai/choices:set", // Can change the model, agent or permission level for later turns.
  "chat/images:save",
  "chat/folders:check", // Probes arbitrary paths on the caller's device.
  "chat/folders:resolve", // Resolves and can create a caller-selected folder.
  "chat/threads:setFolder", // Binds the thread to a caller-selected folder.
  "chat/threads:unnamed", // Only the turn hook that asks for a name needs it.
  "chat/threads:start", // Creates another thread and posts as the member.
  "chat/threads:remove", // Deletes a chat thread and schedules associated cleanup.
  "chat/threads:removeLocal", // Deletes a chat thread and may remove its worktree.
  "code/projects:create", // Projects hold commands that run on the person's computer.
  "code/project-settings:update", // Projects hold commands that run on the person's computer.
  "code/projects:remove", // Only the person removes a project.
  "code/worktrees:start", // Creates a worktree from a caller-selected path.
  "code/worktrees:startProject", // Starts another thread and posts as the member.
  "code/worktrees:cloneRemote", // Downloads a repository with the person's Git sign-in.
  "code/worktrees:place", // Shows where the person keeps worktrees.
  "code/worktrees:cleanSettled", // Removes the worktrees of a settled thread.
  "code/worktrees:settled", // Removes the worktrees of a settled thread.
  "code/worktrees:reopened", // Recreates the worktrees of a reopened thread.
  "code/worktrees:setup", // Runs the project's setup commands.
  "code/worktrees:branches", // Reads Git metadata from a caller-selected path.
  "code/worktrees:locate", // Adopts a worktree at a caller-selected path.
  "code/worktrees:status", // Reconciles and writes the worktree state on the person’s device.
  "code/worktrees:restore", // Recreates a worktree on the person's machine.
  "code/worktrees:inspect", // Reads Git metadata from a caller-selected path.
  "code/worktrees:cleanupPending", // Removes worktrees waiting for cleanup.
  "code/hooks:prune", // Removes snapshot refs and stashes from the thread repository.
  "code/snapshots:after", // Writes a snapshot from a caller-selected path.
  "code-sync/bases:get", // The base can disclose information about the configured Git remote.
]);

const syncStatusQueries: ReadonlySet<string> = new Set([
  "code-sync/copies:mine",
  "code-sync/set-asides:mine",
  "code-sync/versions:forTurn",
  "code-sync/versions:heads",
  "code-sync/versions:list",
  "code-sync/versions:newest",
]);

export const crossThreadQueries: ReadonlySet<string> = new Set([
  "chat/threads:list",
  "chat/threads:recentFolders",
  "ai/threads:statuses",
  "code/worktree-data:otherLocations",
  "code/worktree-data:pending",
  "code-sync/versions:heads",
]);

// Core member, device and plugin administration are outside the function catalog.
export function excludedFunction(plugin: string, module: string, qualifiedName: string, kind?: PublicFunction["kind"]): boolean {
  return excludedPlugins.has(plugin) ||
    (plugin === "mcp" && module !== "servers") ||
    excludedModules.has(`${plugin}/${module}`) ||
    excludedFunctions.has(qualifiedName) ||
    (plugin === "code" && module === "worktree-data" && kind === "mutation") ||
    (plugin === "code-sync" && (kind !== "query" || !syncStatusQueries.has(qualifiedName)));
}
