import { v, type QueryContext, type ModelFromSchema } from "@tokamaq/sdk";
import { enabledTools, toCatalog } from "./catalog";
import { publicFunctions } from "./core";
import { internalQuery, mutation, query } from "./functions";
import type schema from "./schema";

async function rules(ctx: QueryContext<ModelFromSchema<typeof schema>>) {
  const rows = await ctx.db.query("rules")
    .withIndex("by_member", (q) => q.eq("member", ctx.auth.user.id)).collect();
  return {
    plugins: rows.filter((row) => row.scope === "plugin").map(({ name, enabled }) => [name, enabled] as const),
    functions: rows.filter((row) => row.scope === "function").map(({ name, enabled }) => [name, enabled] as const),
  };
}

export const ownRules = internalQuery({ handler: rules });

export const tools = query({
  handler: async (ctx) => {
    const catalog = toCatalog(await publicFunctions(ctx));
    const own = await rules(ctx);
    const enabled = new Set(enabledTools(catalog, new Map(own.plugins), new Map(own.functions)).map(({ name }) => name));
    const plugins = new Map(own.plugins);
    return catalog.map(({ plugin, functionName, kind, name, description }) => ({
      plugin, functionName, kind, description, enabled: enabled.has(name),
      pluginRule: plugins.get(plugin) ?? null,
    }));
  },
});

export const setTool = mutation({
  args: {
    scope: v.union(v.literal("plugin"), v.literal("function")), name: v.string(),
    enabled: v.union(v.boolean(), v.null()),
  },
  handler: async (ctx, { scope, name, enabled }) => {
    const catalog = toCatalog(await publicFunctions(ctx));
    if (!catalog.some((tool) => (scope === "plugin" ? tool.plugin : tool.functionName) === name))
      throw new Error("That tool is unavailable.");
    const member = ctx.auth.user.id;
    const row = await ctx.db.query("rules").withIndex("by_rule", (q) =>
      q.eq("member", member).eq("scope", scope).eq("name", name)).first();
    if (enabled === null) {
      if (row) await ctx.db.delete(row._id);
    } else if (row) await ctx.db.patch(row._id, { enabled });
    else await ctx.db.insert("rules", { member, scope, name, enabled });
  },
});
