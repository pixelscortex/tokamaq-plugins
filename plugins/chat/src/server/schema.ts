import { schema, table, t, v } from "@tokamaq/sdk";

import { textPart, toolPart, planPart, permissionPart } from "./messages/parts";

export default schema({
  // A deletion on another device leaves a path-free instruction for the owning Runner.
  cleanupRequests: table({
    threadId: v.id("threads"),
    userId: t.string(),
    deviceId: t.string(),
  }).unique("by_caller_thread", (f) => [f.userId, f.deviceId, f.threadId]).server(),
  checkouts: table({
    userId: t.string(),
    deviceId: t.string(),
    threadId: v.id("threads"),
    kind: t.union(t.literal("chosen"), t.literal("own")),
    path: t.string(),
    origin: t.string().optional(),
    updatedAt: t.number(),
  }).unique("by_caller_thread", (f) => [f.userId, f.deviceId, f.threadId]).runner(),
  threads: table({
    // The user id of whoever sent the first message. Their computer holds the folder.
    createdBy: v.optional(v.string()),
    // Historical rows can still carry this field. No current handler writes it.
    backend: v.optional(
      v.object({
        kind: v.literal("plugin"),
        plugin: v.string(),
        backendId: v.string(),
        settings: v.optional(v.any()),
        state: v.optional(v.any()),
      }),
    ),
    title: v.string(),
    archived: v.optional(v.boolean()),
    // Navigation metadata only. Never store a checkout path or grant access here.
    scope: v.optional(v.object({ surface: v.string(), projectId: v.optional(v.string()) })),
    parentThreadId: v.optional(v.id("threads")),
    // Only the Runner knows the actual path. Existing rows are checked during migration.
    folder: v.optional(v.object({ kind: v.literal("own") })),
    localFolder: v.optional(v.union(v.literal("chosen"), v.literal("worktree"))),
    // Older rows have no device provenance.
    folderDevice: v.optional(v.string()),
    // Other devices where the creator explicitly attached a separate checkout.
    linkedDevices: t.array(t.string()).optional(),
    createdAt: v.number(),
    updatedAt: v.number(),
  }).index("by_updatedAt", (f) => [f.updatedAt]).server(),
  messages: table({
    threadId: v.id("threads"),
    role: v.union(v.literal("user"), v.literal("assistant")),
    author: v.optional(v.object({ id: v.string(), name: v.string() })),
    askedBy: v.optional(v.object({ id: v.string(), name: v.string() })),
    parts: v.array(v.union(textPart, toolPart, planPart, permissionPart)),
    taskPrompt: v.optional(v.literal(true)),
    /**
     * On a delegated child thread's first prompt: the parent agent that wrote
     * it (`agent:<id>` and its name as a reply header shows it). The prompt is
     * still the person's (`author`), sent on their behalf; the header names the agent.
     */
    delegatedBy: v.optional(v.object({ id: v.string(), name: v.string() })),
    status: v.union(
      v.literal("queued"),
      v.literal("streaming"),
      v.literal("complete"),
      v.literal("error"),
      v.literal("cancelled"),
      // A reply whose writer went away before it ended, kept as it was (`error` says why).
      v.literal("interrupted"),
    ),
    error: v.optional(v.string()),
    // Stored by earlier versions; current replies identify the agent by author.
    agent: v.optional(v.object({ plugin: v.string(), backendId: v.string() })),
    // A reply written by another plugin (e.g. `ai`) through `replies:*`. Only the
    // holder of this token, chosen by that plugin when it opened the reply, can
    // write to it. Never sent to windows.
    replyToken: v.optional(v.string()),
    createdAt: v.number(),
  }).index("by_threadId_createdAt", (f) => [f.threadId, f.createdAt]).server(),
});
