import { schema, table, v } from "@tokamaq/sdk";

const worktreeFields = {
  repoRoot: v.string(),
  gitCommonDir: v.string(),
  path: v.string(),
  gitDir: v.string(),
  prefix: v.string(),
  dataRoot: v.string(),
  digest: v.string(),
  slug: v.string(),
  reservedPath: v.string(),
  branch: v.string(),
  baseRef: v.string(),
  baseCommit: v.string(),
};
export const worktreeState = v.union(v.literal("provisioning"), v.literal("ready"), v.literal("missing"));

/** Where a project's new threads work. */
export const projectWorkspace = v.union(v.literal("worktrees"), v.literal("original"));

export default schema({
  worktrees: table({
    ...worktreeFields,
    threadId: v.id("threads"),
    userId: v.string(),
    deviceId: v.string(),
    state: worktreeState,
    createdAt: v.number(),
    pendingCleanup: v.optional(v.boolean()),
    /** The folder new worktrees went in, when it was not the app's own. */
    worktreeRoot: v.optional(v.string()),
    /** A project thread: the folder that holds its repositories, and this one's name in it. */
    workspace: v.optional(v.string()),
    name: v.optional(v.string()),
    /** Every repository of a project thread after the first. */
    extra: v.optional(v.boolean()),
    /** The agent chose the branch, or it can no longer change. */
    branchNamed: v.optional(v.boolean()),
    setup: v.optional(v.string()),
    setupState: v.optional(v.union(v.literal("pending"), v.literal("running"), v.literal("done"), v.literal("failed"))),
    /** Ignored folders the setup command made; removing the worktree may delete them. */
    setupFolders: v.optional(v.array(v.string())),
    cleanup: v.optional(v.string()),
    recovery: v.optional(v.union(v.null(), v.object({ gitDir: v.string(), path: v.string() }))),
  }).index("by_thread", (f) => [f.threadId])
    .index("by_caller", (f) => [f.userId, f.deviceId, f.threadId])
    .index("by_device", (f) => [f.deviceId, f.pendingCleanup]).runner(),
  threadRepos: table({
    threadId: v.id("threads"),
    userId: v.string(),
    deviceId: v.string(),
    path: v.string(),
    name: v.string(),
    addedAt: v.number(),
    primary: v.optional(v.boolean()),
  }).index("by_caller_thread", (f) => [f.userId, f.deviceId, f.threadId]).runner(),
  projects: table({
    userId: v.string(),
    deviceId: v.string(),
    name: v.string(),
    badge: v.string(),
    color: v.string(),
    repos: v.array(v.string()),
    repoOptions: v.optional(v.array(v.object({
      path: v.string(),
      baseRef: v.optional(v.string()),
      setup: v.optional(v.string()),
      /** The address of a repository whose folder is Tokamaq's own copy. */
      remote: v.optional(v.string()),
      /** The person's folder the project used before it used the remote. Its older threads stay in the project. */
      localFolder: v.optional(v.string()),
    }))),
    workspace: v.optional(projectWorkspace),
    cleanup: v.optional(v.string()),
    branchNames: v.optional(v.string()),
    lastRepos: v.optional(v.array(v.string())),
    createdAt: v.number(),
  }).index("by_caller", (f) => [f.userId, f.deviceId]).runner(),
});
