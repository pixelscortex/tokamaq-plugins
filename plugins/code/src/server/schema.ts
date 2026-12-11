import { defineSchema, defineTable, v } from "@tokamaq/sdk";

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

export default defineSchema({
  worktrees: defineTable({
    ...worktreeFields,
    threadId: v.id("threads"),
    userId: v.string(),
    deviceId: v.string(),
    state: worktreeState,
    createdAt: v.number(),
    pendingCleanup: v.optional(v.boolean()),
    recovery: v.optional(v.union(v.null(), v.object({ gitDir: v.string(), path: v.string() }))),
  }).index("by_thread", ["threadId"])
    .index("by_caller", ["userId", "deviceId", "threadId"])
    .index("by_device", ["deviceId", "pendingCleanup"]),
  threadRepos: defineTable({
    threadId: v.id("threads"),
    userId: v.string(),
    deviceId: v.string(),
    path: v.string(),
    name: v.string(),
    addedAt: v.number(),
  }).index("by_caller_thread", ["userId", "deviceId", "threadId"]),
  projects: defineTable({
    userId: v.string(),
    deviceId: v.string(),
    name: v.string(),
    badge: v.string(),
    color: v.string(),
    repos: v.array(v.string()),
    createdAt: v.number(),
  }).index("by_caller", ["userId", "deviceId"]),
});
