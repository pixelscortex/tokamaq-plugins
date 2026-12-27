import { schema, table, v } from "@tokamaq/sdk";

export const tool = v.object({
  name: v.string(),
  functionName: v.string(),
  originalName: v.optional(v.string()),
  description: v.optional(v.string()),
  kind: v.union(v.literal("query"), v.literal("mutation"), v.literal("action")),
});

export default schema({
  hostedLogins: table({
    member: v.string(),
    name: v.string(),
    sealed: v.string(),
    version: v.string(),
    busyUntil: v.number(),
  })
    .unique("by_member_name", (f) => [f.member, f.name])
    .server(),
  oauthReturns: table({
    hash: v.string(),
    member: v.string(),
    device: v.string(),
    expiresAt: v.number(),
    sealed: v.optional(v.string()),
    used: v.optional(v.boolean()),
  })
    .index("by_hash", (f) => [f.hash])
    .index("by_owner", (f) => [f.member, f.device])
    .index("by_expiry", (f) => [f.expiresAt])
    .server(),
  sessions: table({
    hash: v.string(),
    id: v.optional(v.string()),
    grant: v.optional(v.string()),
    closed: v.optional(v.boolean()),
    threadId: v.string(),
    turnId: v.string(),
    member: v.string(),
    device: v.string(),
    tools: v.array(tool),
    expiresAt: v.number(),
  })
    .index("by_hash", (f) => [f.hash])
    .index("by_expiry", (f) => [f.expiresAt])
    .index("by_turn", (f) => [f.turnId])
    .index("by_id", (f) => [f.id])
    .index("by_owner_closed", (f) => [f.member, f.device, f.closed])
    .index("by_member_thread", (f) => [f.member, f.threadId])
    .server(),
  rules: table({
    member: v.string(),
    scope: v.union(v.literal("plugin"), v.literal("function")),
    name: v.string(),
    enabled: v.boolean(),
  })
    .index("by_member", (f) => [f.member])
    .index("by_rule", (f) => [f.member, f.scope, f.name])
    .server(),
  threadOverrides: table({
    member: v.string(),
    threadId: v.string(),
    kind: v.union(v.literal("server"), v.literal("plugin")),
    name: v.string(),
    enabled: v.boolean(),
  })
    .index("by_member_thread", (f) => [f.member, f.threadId])
    .index("by_override", (f) => [f.member, f.threadId, f.kind, f.name])
    .server(),
  calls: table({
    member: v.string(),
    sequence: v.optional(v.number()),
    threadId: v.optional(v.string()),
    turnId: v.string(),
    tool: v.string(),
    ok: v.boolean(),
    reason: v.optional(v.string()),
  })
    .index("by_member_sequence", (f) => [f.member, f.sequence])
    .server(),
});
