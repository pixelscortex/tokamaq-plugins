import { v } from "@tokamaq/sdk";
import { loopbackEndpoint } from "./core";
import { internalAction, internalMutation } from "./functions";
import { tool } from "./schema";

export const endpoint = internalAction({ handler: loopbackEndpoint });

export const save = internalMutation({
  args: {
    hash: v.string(), threadId: v.string(), turnId: v.string(), folder: v.string(),
    tools: v.array(tool), expiresAt: v.number(),
  },
  handler: async (ctx, args) => {
    await ctx.db.insert("sessions", {
      ...args, member: ctx.auth.user.id, device: ctx.auth.device.id,
    });
  },
});

export const drop = internalMutation({
  args: { hash: v.string() },
  handler: async (ctx, { hash }) => {
    const row = await ctx.db.query("sessions").withIndex("by_hash", (q) => q.eq("hash", hash)).first();
    if (row && row.member === ctx.auth.user.id && row.device === ctx.auth.device.id) await ctx.db.delete(row._id);
  },
});

export const sweep = internalMutation({
  handler: async (ctx) => {
    const expired = await ctx.db.query("sessions").withIndex("by_expiry", (q) =>
      q.lte("expiresAt", Date.now())).take(128);
    for (const row of expired) await ctx.db.delete(row._id);
  },
});
