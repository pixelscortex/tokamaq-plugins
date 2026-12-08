import { v } from "@tokamaq/sdk";
import { internalMutation, query } from "./functions";

export const lifetime = 10 * 60_000;

export const arm = internalMutation({
  args: { hash: v.string() },
  async handler(ctx, { hash }) {
    const member = ctx.auth.user.id;
    const device = ctx.auth.device.id;
    const rows = await ctx.db.query("oauthReturns").withIndex("by_owner", (q) => q.eq("member", member).eq("device", device)).take(33);
    const now = Date.now();
    const live = rows.filter((row) => row.expiresAt > now);
    if (live.length >= 32) throw new Error("Too many pending MCP connections.");
    for (const row of rows) if (row.expiresAt <= now) await ctx.db.delete(row._id);
    await ctx.db.insert("oauthReturns", { hash, member, device, expiresAt: now + lifetime });
  },
});

export const receive = internalMutation({
  args: { hash: v.string(), sealed: v.string() },
  async handler(ctx, { hash, sealed }) {
    if (ctx.call.user || !/^[a-f0-9]{64}$/.test(hash) || sealed.length > 55_000) return false;
    const row = await ctx.db.query("oauthReturns").withIndex("by_hash", (q) => q.eq("hash", hash)).first();
    if (!row || row.used || row.sealed || row.expiresAt <= Date.now()) return false;
    await ctx.db.patch(row._id, { sealed });
    return true;
  },
});

export const status = query({
  args: { hash: v.string() },
  async handler(ctx, { hash }) {
    const row = await ctx.db.query("oauthReturns").withIndex("by_hash", (q) => q.eq("hash", hash)).first();
    return Boolean(row?.sealed && !row.used && row.expiresAt > Date.now() &&
      row.member === ctx.auth.user.id && row.device === ctx.auth.device.id);
  },
});

export const take = internalMutation({
  args: { hash: v.string(), pasted: v.boolean() },
  async handler(ctx, { hash, pasted }) {
    const row = await ctx.db.query("oauthReturns").withIndex("by_hash", (q) => q.eq("hash", hash)).first();
    if (!row || row.used || row.expiresAt <= Date.now() ||
        row.member !== ctx.auth.user.id || row.device !== ctx.auth.device.id || (!pasted && !row.sealed)) return null;
    const { _id, _creationTime, sealed, ...attempt } = row;
    await ctx.db.replace(_id, { ...attempt, used: true });
    return { sealed: sealed ?? null };
  },
});
