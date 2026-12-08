import { httpAction, v } from "@tokamaq/sdk";
import { internal } from "./_generated/internal";
import { activeHubCount } from "./hub";
import { action, internalQuery, mutation, query } from "./functions";

export const count = query({
  args: { turnId: v.string() },
  handler: async (ctx, { turnId }) => (await ctx.db.query("sessions")
    .withIndex("by_turn", (q) => q.eq("turnId", turnId)).collect()).length,
});


export const hasCaller = internalQuery({ handler: (ctx) => Boolean(ctx.call.user) });

export const grant = httpAction({
  path: "/grant-probe",
  async handler(ctx) {
    const signedIn = await ctx.runQuery(internal["session-probe"].hasCaller, {}).catch(() => false);
    return new Response(null, { status: signedIn ? 204 : 401 });
  },
});

export const endedWithoutClose = mutation({
  args: { turnId: v.string() },
  async handler(ctx, { turnId }) {
    const row = await ctx.db.query("sessions").withIndex("by_turn", (q) => q.eq("turnId", turnId)).first();
    if (!row) throw new Error("Missing test session");
    await ctx.db.patch(row._id, { closed: true });
  },
});

export const expire = mutation({
  args: { turnId: v.string() },
  async handler(ctx, { turnId }) {
    const row = await ctx.db.query("sessions").withIndex("by_turn", (q) => q.eq("turnId", turnId)).first();
    if (row) await ctx.db.patch(row._id, { expiresAt: Date.now() - 1 });
  },
});

export const sessionOwner = mutation({
  args: { turnId: v.string(), difference: v.union(v.literal("member"), v.literal("device"), v.literal("none")) },
  async handler(ctx, { turnId, difference }) {
    const row = await ctx.db.query("sessions").withIndex("by_turn", (q) => q.eq("turnId", turnId)).first();
    if (!row) throw new Error("Missing test session");
    await ctx.db.patch(row._id, {
      member: difference === "member" ? "another-member" : ctx.auth.user.id,
      device: difference === "device" ? "another-device" : ctx.auth.device.id,
    });
  },
});

export const grantOnce = action({
  on: "caller",
  args: { threadId: v.id("threads") },
  async handler(ctx) {
    return ctx.callerGrant.mint(2_000);
  },
});

export const fullGrants = action({
  on: "caller",
  args: { threadId: v.id("threads") },
  async handler(ctx) {
    for (let i = 0; i < 64; i++) {
      try { await ctx.callerGrant.mint(60_000); }
      catch { return i; }
    }
    return 64;
  },
});

export const hubs = action({ on: "caller", handler: () => activeHubCount() });
