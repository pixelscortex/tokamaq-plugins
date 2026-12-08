import { defineSchema, defineTable, v } from "@tokamaq/sdk";

export const tool = v.object({
  name: v.string(),
  functionName: v.string(),
  kind: v.union(v.literal("query"), v.literal("mutation"), v.literal("action")),
});

export default defineSchema({
  sessions: defineTable({
    hash: v.string(),
    threadId: v.string(),
    turnId: v.string(),
    member: v.string(),
    device: v.string(),
    folder: v.string(),
    tools: v.array(tool),
    expiresAt: v.number(),
  }).index("by_hash", ["hash"]).index("by_expiry", ["expiresAt"]),
});
