import { v } from "@tokamaq/sdk";
import { internalMutation, query } from "./functions";

const limit = 50;

export const recent = query({
  handler: async (ctx) => {
    const rows = await ctx.db.query("calls")
      .withIndex("by_member", (q) => q.eq("member", ctx.auth.user.id)).order("desc").take(limit);
    return rows.map(({ turnId, tool, ok, _creationTime: at }) => ({ turnId, tool, ok, at }));
  },
});

export const record = internalMutation({
  args: { hash: v.string(), tool: v.string(), ok: v.boolean() },
  handler: async (ctx, { hash, tool, ok }) => {
    const row = await ctx.db.query("sessions").withIndex("by_hash", (q) => q.eq("hash", hash)).first();
    if (!row || row.member !== ctx.call.user?.id || row.device !== ctx.call.device?.id ||
        row.threadId !== ctx.call.threadId) return;
    const calls = await ctx.db.query("calls").withIndex("by_member", (q) =>
      q.eq("member", row.member)).order("desc").take(limit);
    if (calls.length === limit) await ctx.db.delete(calls[limit - 1]!._id);
    await ctx.db.insert("calls", { member: row.member, turnId: row.turnId, tool, ok });
  },
});
