import { defineSchema, defineTable, v } from "@tokamaq/sdk";

export const worktreeFields = {
  repoRoot: v.string(),
  gitCommonDir: v.string(),
  path: v.string(),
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
  }).index("by_thread", ["threadId"]).index("by_caller", ["userId", "deviceId", "threadId"]),
});
