import { createTrigger, v, type AuthContext, type DatabaseReader, type ModelFromSchema } from "@tokamaq/sdk";
import { loopbackEndpoint } from "./core";
import { internalAction, internalMutation, internalQuery } from "./functions";
import schema, { tool } from "./schema";
import { tables } from "plugin:ai/tables";

export const endpoint = internalAction({ handler: loopbackEndpoint });

export const save = internalMutation({
  args: {
    id: v.string(), grant: v.string(), hash: v.string(), threadId: v.string(), turnId: v.string(), folder: v.string(),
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

async function ownedSession(db: DatabaseReader<ModelFromSchema<typeof schema>>, auth: AuthContext, id: string) {
  const row = await db.query("sessions").withIndex("by_id", (q) => q.eq("id", id)).first();
  return row && row.member === auth.user.id && row.device === auth.device.id ? row : null;
}

export const owned = internalQuery({
  args: { id: v.string() },
  handler: (ctx, { id }) => ownedSession(ctx.db, ctx.auth, id),
});

export const markClosed = internalMutation({
  args: { id: v.string() },
  async handler(ctx, { id }) {
    const row = await ownedSession(ctx.db, ctx.auth, id);
    if (row && !row.closed) await ctx.db.patch(row._id, { closed: true });
  },
});

export const closedForCaller = internalQuery({
  async handler(ctx) {
    return ctx.db.query("sessions").withIndex("by_owner_closed", (q) =>
      q.eq("member", ctx.auth.user.id).eq("device", ctx.auth.device.id).eq("closed", true)).take(128);
  },
});

// Maintenance has no caller identity and cannot invoke actions. Expired grants
// are already invalid in core; a signed-in action retries terminal rows sooner.
export const sweep = internalMutation({
  handler: async (ctx) => {
    const expired = await ctx.db.query("sessions").withIndex("by_expiry", (q) =>
      q.lte("expiresAt", Date.now())).take(128);
    for (const row of expired) await ctx.db.delete(row._id);
  },
});

export const admit = internalQuery({
  args: { hash: v.string() },
  handler: async (ctx, { hash }) => {
    const row = await ctx.db.query("sessions").withIndex("by_hash", (q) => q.eq("hash", hash)).first();
    if (!row || row.closed || !row.id || !row.grant || row.expiresAt <= Date.now() ||
        row.member !== ctx.call.user?.id || row.device !== ctx.call.device?.id ||
        row.threadId !== ctx.call.threadId) return null;
    return { tools: row.tools, threadId: row.threadId };
  },
});

export const turnEnded = createTrigger(schema)(tables.turns, async (ctx, change) => {
  if (change.operation === "insert" ||
      (change.operation === "update" && ["queued", "running", "waiting"].includes(change.newDoc.state))) return;
  const rows = await ctx.db.query("sessions").withIndex("by_turn", (q) => q.eq("turnId", change.id)).collect();
  for (const row of rows) await ctx.db.patch(row._id, { closed: true });
});
