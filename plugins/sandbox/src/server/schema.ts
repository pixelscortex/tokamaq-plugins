import { defineSchema, defineTable, v } from "@tokamaq/sdk";
export const agent = v.union(v.literal("claude"), v.literal("codex"), v.literal("antigravity"));
export default defineSchema({
  workers: defineTable({ provider: v.string(), seen: v.number() }).unique("by_provider", [
    "provider",
  ]),
  jobs: defineTable({
    profileId: v.string(),
    owner: v.string(),
    device: v.string(),
    threadId: v.string(),
    provider: v.string(),
    agent,
    model: v.string(),
    effort: v.optional(v.string()),
    prompt: v.string(),
    status: v.string(),
    grant: v.string(),
    expires: v.number(),
    lease: v.string(),
    mcpId: v.optional(v.string()),
    session: v.optional(v.string()),
    message: v.optional(v.string()),
  })
    .unique("by_thread", ["owner", "threadId"])
    .index("by_expiry", ["status", "expires"])
    .index("by_queue", ["provider", "status", "expires"]),
});
