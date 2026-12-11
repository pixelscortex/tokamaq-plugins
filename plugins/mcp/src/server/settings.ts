import { v, type MutationContext, type QueryContext, type ModelFromSchema } from "@tokamaq/sdk";
import { enabledTools, toCatalog } from "./catalog";
import { publicFunctions } from "./core";
import { internalMutation, internalQuery, mutation, query } from "./functions";
import type schema from "./schema";

type Model = ModelFromSchema<typeof schema>;

const mcpRuleName = "*";

async function mcpEnabled(ctx: QueryContext<Model>) {
  const row = await ctx.db.query("rules")
    .withIndex("by_rule", (q) => q.eq("member", ctx.auth.user.id).eq("scope", "plugin").eq("name", mcpRuleName))
    .first();
  return row?.enabled !== false;
}

export const isEnabled = internalQuery({ handler: mcpEnabled });

export const state = query({
  handler: async (ctx) => ({ enabled: await mcpEnabled(ctx) }),
});

export const setEnabled = mutation({
  args: { enabled: v.boolean() },
  handler: async (ctx, { enabled }) => {
    const member = ctx.auth.user.id;
    const row = await ctx.db.query("rules")
      .withIndex("by_rule", (q) => q.eq("member", member).eq("scope", "plugin").eq("name", mcpRuleName))
      .first();
    if (row) {
      if (row.enabled !== enabled) await ctx.db.patch(row._id, { enabled });
    } else {
      await ctx.db.insert("rules", { member, scope: "plugin", name: mcpRuleName, enabled });
    }
  },
});

async function rules(ctx: QueryContext<Model>) {
  const rows = await ctx.db.query("rules")
    .withIndex("by_member", (q) => q.eq("member", ctx.auth.user.id)).collect();
  return rows.filter((row) => row.scope === "function").map(({ name, enabled }) => [name, enabled] as const);
}

export const ownRules = internalQuery({ handler: rules });

export const tools = query({
  handler: async (ctx) => {
    const catalog = toCatalog(await publicFunctions(ctx));
    const enabled = new Set(enabledTools(catalog, new Map(await rules(ctx))).map(({ name }) => name));
    return catalog.map(({ plugin, functionName, kind, name, description, crossThread }) => ({
      plugin, functionName, kind, description, crossThread, enabled: enabled.has(name),
    }));
  },
});

async function saveRule(ctx: MutationContext<Model>, name: string, enabled: boolean) {
  const member = ctx.auth.user.id;
  const row = await ctx.db.query("rules").withIndex("by_rule", (q) =>
    q.eq("member", member).eq("scope", "function").eq("name", name)).first();
  if (row) {
    if (row.enabled !== enabled) await ctx.db.patch(row._id, { enabled });
  } else {
    await ctx.db.insert("rules", { member, scope: "function", name, enabled });
  }
}

export const setTool = mutation({
  args: { scope: v.literal("function"), name: v.string(), enabled: v.boolean() },
  handler: async (ctx, { name, enabled }) => {
    const catalog = toCatalog(await publicFunctions(ctx));
    if (!catalog.some((tool) => tool.functionName === name)) throw new Error("That tool is unavailable.");
    await saveRule(ctx, name, enabled);
  },
});

export const enableQueries = mutation({
  args: { plugin: v.string() },
  handler: async (ctx, { plugin }) => {
    const catalog = toCatalog(await publicFunctions(ctx));
    for (const { functionName } of catalog.filter((tool) => tool.plugin === plugin && tool.kind === "query"))
      await saveRule(ctx, functionName, true);
  },
});

export const setPlugin = mutation({
  args: { plugin: v.string(), enabled: v.boolean() },
  handler: async (ctx, { plugin, enabled }) => {
    const tools = toCatalog(await publicFunctions(ctx)).filter((tool) => tool.plugin === plugin);
    if (!tools.length) throw new Error("That plugin has no tools.");
    for (const { functionName } of tools) await saveRule(ctx, functionName, enabled);
  },
});

export const setSource = internalMutation({
  args: { rule: v.string(), enabled: v.boolean() },
  handler: (ctx, { rule, enabled }) => saveRule(ctx, rule, enabled),
});

async function readThreadOverrides(ctx: QueryContext<Model>, threadId: string) {
  const rows = await ctx.db.query("threadOverrides")
    .withIndex("by_member_thread", (q) => q.eq("member", ctx.auth.user.id).eq("threadId", threadId))
    .collect();
  return rows.map(({ kind, name, enabled }) => ({ kind, name, enabled }));
}

export const threadOverrides = query({
  args: { threadId: v.string() },
  handler: (ctx, { threadId }) => readThreadOverrides(ctx, threadId),
});

export const ownThreadOverrides = internalQuery({
  args: { threadId: v.string() },
  handler: (ctx, { threadId }) => readThreadOverrides(ctx, threadId),
});

export const setThreadOverride = mutation({
  args: {
    threadId: v.string(),
    kind: v.union(v.literal("server"), v.literal("plugin")),
    name: v.string(),
    enabled: v.boolean(),
  },
  handler: async (ctx, { threadId, kind, name, enabled }) => {
    const member = ctx.auth.user.id;
    const row = await ctx.db.query("threadOverrides")
      .withIndex("by_override", (q) => q.eq("member", member).eq("threadId", threadId).eq("kind", kind).eq("name", name))
      .first();
    if (enabled) {
      if (row) await ctx.db.delete(row._id);
    } else if (row) {
      if (row.enabled !== false) await ctx.db.patch(row._id, { enabled: false });
    } else {
      await ctx.db.insert("threadOverrides", { member, threadId, kind, name, enabled: false });
    }
  },
});

export const clearThreadOverrides = mutation({
  args: { threadId: v.string() },
  handler: async (ctx, { threadId }) => {
    const rows = await ctx.db.query("threadOverrides")
      .withIndex("by_member_thread", (q) => q.eq("member", ctx.auth.user.id).eq("threadId", threadId))
      .collect();
    for (const row of rows) await ctx.db.delete(row._id);
  },
});

export const threadActive = query({
  args: { threadId: v.string() },
  handler: async (ctx, { threadId }) => {
    const now = Date.now();
    const rows = await ctx.db.query("sessions")
      .withIndex("by_member_thread", (q) => q.eq("member", ctx.auth.user.id).eq("threadId", threadId))
      .collect();
    return rows.some((row) => !row.closed && row.expiresAt > now);
  },
});
