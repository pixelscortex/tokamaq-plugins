import { v } from "@tokamaq/sdk";
import { internalMutation, query } from "./functions";

const limit = 50;

export const recent = query({
  handler: async (ctx) => {
    const rows = await ctx.db.query("calls")
      .withIndex("by_member_sequence", (q) => q.eq("member", ctx.auth.user.id)).order("desc").take(limit);
    return rows.map(({ turnId, tool, ok, reason, _creationTime: at }) => ({ turnId, tool, ok, ...(reason && { reason }), at }));
  },
});

/** For agents: only the calls made in the thread they run in. */
export const thread = query({
  handler: async (ctx) => {
    const threadId = ctx.call.threadId;
    if (!threadId) return [];
    const rows = await ctx.db.query("calls")
      .withIndex("by_member_sequence", (q) => q.eq("member", ctx.auth.user.id)).order("desc").take(limit);
    return rows.filter((row) => row.threadId === threadId)
      .map(({ tool, ok, reason, _creationTime: at }) => ({
        tool, ok, ...(reason && { reason }), at: new Date(at).toISOString(),
      }));
  },
});

export const record = internalMutation({
  args: { hash: v.string(), tool: v.string(), ok: v.boolean(), reason: v.optional(v.string()) },
  async handler(ctx, { hash, ...call }) {
    const row = await ctx.db.query("sessions").withIndex("by_hash", (q) => q.eq("hash", hash)).first();
    if (!row || row.member !== ctx.call.user?.id || row.device !== ctx.call.device?.id ||
        row.threadId !== ctx.call.threadId) return;
    const calls = await ctx.db.query("calls").withIndex("by_member_sequence", (q) =>
      q.eq("member", row.member)).order("desc").take(limit);
    const sequence = (calls[0]?.sequence ?? 0) + 1;
    for (const old of calls.slice(limit - 1)) await ctx.db.delete(old._id);
    await ctx.db.insert("calls", { ...call, member: row.member, threadId: row.threadId, turnId: row.turnId, sequence });
  },
});
