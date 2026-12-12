import { internal } from "./_generated/internal";
import { createApi, createTrigger, pluginOnly, v, type AuthContext, type DatabaseReader, type FunctionReference, type ModelFromSchema, type QueryContext } from "@tokamaq/sdk";
import { turnEndpoint, mintGrant, revokeGrant } from "./core";
import { internalAction, internalMutation, internalQuery, query } from "./functions";
import schema, { tool } from "./schema";
import { hasTaskTools, taskTools } from "./task-tools";
import { tables } from "plugin:ai/tables";

export const endpoint = internalAction({ handler: turnEndpoint });

// Mint on the server that receives the HTTP call, after the AI ticket is consumed.
export const issue = internalAction({
  args: {id: v.string()},
  async handler(ctx,{id}):Promise<string> {
    if (!await ctx.runQuery(internal.sessions.reserved,{id})) throw new Error("Missing session reservation.");
    return mintGrant(ctx);
  },
});
export const release = internalAction({
  args:{grant:v.string()}, handler: async (ctx,{grant})=>{await revokeGrant(ctx,grant);return null;},
});
export const reserved = internalQuery({
  args:{id:v.string()},
  async handler(ctx,{id}) {
    const row=await ownedSession(ctx.db,ctx.auth,id);
    return !!row && !row.closed && !row.grant && row.expiresAt>Date.now() && row.threadId===ctx.call.threadId;
  },
});

const ai = createApi<{ mcpTicket: {
  consume: FunctionReference<"mutation", { turnId: string; ticketHash: string }, boolean>;
} }>("ai");

export const reserve = internalMutation({
  args: {
    id: v.string(), hash: v.string(), threadId: v.string(), turnId: v.string(), folder: v.string(),
    tools: v.array(tool), expiresAt: v.number(), ticketHash: v.string(),
  },
  handler: async (ctx, { ticketHash, ...session }) => {
    if (!await ctx.runMutation(ai.mcpTicket.consume, { turnId: session.turnId, ticketHash })) return false;
    await ctx.db.insert("sessions", {
      ...session, member: ctx.auth.user.id, device: ctx.auth.device.id,
    });
    return true;
  },
});

export const attachGrant = internalMutation({
  args: { id: v.string(), grant: v.string(), expiresAt: v.number(), closing: v.boolean() },
  async handler(ctx, { id, grant, expiresAt, closing }) {
    const row = await ownedSession(ctx.db, ctx.auth, id);
    if (!row) return false;
    const closed = closing || row.closed === true;
    await ctx.db.patch(row._id, { grant, expiresAt, closed });
    return !closed;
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

export const hubFolder = internalQuery({
  args: { id: v.string() },
  async handler(ctx, { id }) {
    const row = await ownedSession(ctx.db, ctx.auth, id);
    return row && !row.closed && row.grant && row.expiresAt > Date.now() &&
      row.threadId === ctx.call.threadId ? row.folder : null;
  },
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
      q.eq("member", ctx.auth.user.id).eq("device", ctx.auth.device.id).eq("closed", true)).collect();
  },
});

// The Runner already invalidates grants on restart and plugin reload. Maintenance
// cannot revoke with a member's identity; only delete rows past their grant expiry.
export const sweep = internalMutation({
  handler: async (ctx) => {
    const expired = await ctx.db.query("sessions").withIndex("by_expiry", (q) =>
      q.lte("expiresAt", Date.now())).take(128);
    for (const row of expired) await ctx.db.delete(row._id);
    const returns = await ctx.db.query("oauthReturns").withIndex("by_expiry", (q) =>
      q.lte("expiresAt", Date.now())).take(128);
    for (const row of returns) await ctx.db.delete(row._id);
  },
});

export const admit = internalQuery({
  args: { hash: v.string() },
  handler: async (ctx, { hash }) => {
    const row = await ctx.db.query("sessions").withIndex("by_hash", (q) => q.eq("hash", hash)).first();
    if (!row || row.closed || !row.id || !row.grant || row.expiresAt <= Date.now() ||
        row.member !== ctx.call.user?.id || row.device !== ctx.call.device?.id ||
        row.threadId !== ctx.call.threadId) return null;
    const master = await ctx.db.query("rules")
      .withIndex("by_rule", (q) => q.eq("member", row.member).eq("scope", "plugin").eq("name", "*")).first();
    if (master?.enabled === false) return null;
    return { member:row.member, id: row.id, tools: row.tools, threadId: row.threadId, turnId: row.turnId };
  },
});

async function taskSessionForTurn(ctx: QueryContext<ModelFromSchema<typeof schema>>, { turnId }: { turnId: string }) {
  const sessions = await ctx.db.query("sessions").withIndex("by_turn", (q) => q.eq("turnId", turnId)).collect();
  if (!sessions.some((row) => row.grant && !row.closed && row.expiresAt > Date.now() &&
      row.member === ctx.auth.user.id && row.device === ctx.auth.device.id && row.threadId === ctx.call.threadId &&
      hasTaskTools(row.tools))) return false;
  const master = await ctx.db.query("rules")
    .withIndex("by_rule", (q) => q.eq("member", ctx.auth.user.id).eq("scope", "plugin").eq("name", "*")).first();
  if (master?.enabled === false) return false;
  const rules = await Promise.all(taskTools.map((name) => ctx.db.query("rules")
    .withIndex("by_rule", (q) => q.eq("member", ctx.auth.user.id).eq("scope", "function").eq("name", name)).first()));
  return rules.every((rule) => rule?.enabled !== false);
}

const taskSessionArgs = { turnId: v.string() };
export const taskSession = pluginOnly(query({ args: taskSessionArgs, handler: taskSessionForTurn }));
export const taskSessionEnabled = internalQuery({ args: taskSessionArgs, handler: taskSessionForTurn });

export const turnEnded = createTrigger(schema)(tables.turns, async (ctx, change) => {
  if (change.operation === "insert" ||
      (change.operation === "update" && ["queued", "running", "waiting"].includes(change.newDoc.state))) return;
  const rows = await ctx.db.query("sessions").withIndex("by_turn", (q) => q.eq("turnId", change.id)).collect();
  for (const row of rows) await ctx.db.patch(row._id, { closed: true });
});
