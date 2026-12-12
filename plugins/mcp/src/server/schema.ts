import { defineSchema, defineTable, v } from "@tokamaq/sdk";

export const tool = v.object({
  name: v.string(),
  functionName: v.string(),
  kind: v.union(v.literal("query"), v.literal("mutation"), v.literal("action")),
});

export default defineSchema({
  hostedLogins: defineTable({
    member:v.string(), name:v.string(), sealed:v.string(), version:v.string(), busyUntil:v.number(),
  }).unique("by_member_name",["member","name"]),
  oauthReturns: defineTable({
    hash: v.string(),
    member: v.string(),
    device: v.string(),
    expiresAt: v.number(),
    sealed: v.optional(v.string()),
    used: v.optional(v.boolean()),
  }).index("by_hash", ["hash"]).index("by_owner", ["member", "device"]).index("by_expiry", ["expiresAt"]),
  sessions: defineTable({
    hash: v.string(),
    id: v.optional(v.string()),
    grant: v.optional(v.string()),
    closed: v.optional(v.boolean()),
    threadId: v.string(),
    turnId: v.string(),
    member: v.string(),
    device: v.string(),
    folder: v.string(),
    tools: v.array(tool),
    expiresAt: v.number(),
  }).index("by_hash", ["hash"]).index("by_expiry", ["expiresAt"]).index("by_turn", ["turnId"])
    .index("by_id", ["id"]).index("by_owner_closed", ["member", "device", "closed"])
    .index("by_member_thread", ["member", "threadId"]),
  rules: defineTable({
    member: v.string(),
    scope: v.union(v.literal("plugin"), v.literal("function")),
    name: v.string(),
    enabled: v.boolean(),
  }).index("by_member", ["member"]).index("by_rule", ["member", "scope", "name"]),
  threadOverrides: defineTable({
    member: v.string(),
    threadId: v.string(),
    kind: v.union(v.literal("server"), v.literal("plugin")),
    name: v.string(),
    enabled: v.boolean(),
  }).index("by_member_thread", ["member", "threadId"])
    .index("by_override", ["member", "threadId", "kind", "name"]),
  calls: defineTable({
    member: v.string(),
    sequence: v.optional(v.number()),
    turnId: v.string(),
    tool: v.string(),
    ok: v.boolean(),
  }).index("by_member_sequence", ["member", "sequence"]),
});
