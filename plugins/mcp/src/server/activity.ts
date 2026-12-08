import { v, type MutationContext, type ModelFromSchema } from "@tokamaq/sdk";
import { internalMutation, query } from "./functions";
import type schema from "./schema";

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
  handler: (ctx, { hash, ...call }) => recordCalls(ctx, hash, [call]),
});

export const recordExternal = internalMutation({
  args: { hash: v.string(), calls: v.array(v.object({ tool: v.string(), ok: v.boolean() })) },
  handler: (ctx, { hash, calls }) => recordCalls(ctx, hash, calls.slice(-limit)),
});

async function recordCalls(
  ctx: MutationContext<ModelFromSchema<typeof schema>>, hash: string,
  events: readonly { tool: string; ok: boolean }[],
) {
  const row = await ctx.db.query("sessions").withIndex("by_hash", (q) => q.eq("hash", hash)).first();
  if (!row || row.member !== ctx.call.user?.id || row.device !== ctx.call.device?.id ||
      row.threadId !== ctx.call.threadId) return;
  const calls = await ctx.db.query("calls").withIndex("by_member", (q) =>
    q.eq("member", row.member)).order("desc").take(limit);
  for (const call of calls.slice(limit - events.length)) await ctx.db.delete(call._id);
  for (const call of events) await ctx.db.insert("calls", { ...call, member: row.member, turnId: row.turnId });
}
