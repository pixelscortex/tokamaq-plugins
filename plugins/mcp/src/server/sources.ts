import { v, type CallerActionContext, type JsonObject, type JsonValue } from "@tokamaq/sdk";
import { mcpServerSource, mcpSource, type McpSource } from "../contracts";
import { internal } from "./_generated/internal";
import { excludedFunction } from "./excluded-functions";
import { action } from "./functions";
import { safeReply, toolName } from "./upstream";
import { schemaHash } from "./tool-definition";
import type { McpTool } from "./protocol";

const prefix = "mcp-source:";
type Source = { plugin: string; implementation: McpSource };

export async function providers(ctx: CallerActionContext): Promise<Source[]> {
  const callerOptions = { onUnavailable: () => {} };
  const discover = async (
    values: Promise<readonly McpSource[]>,
    get: (plugin: string) => PromiseLike<McpSource | undefined>,
  ) => {
    const listed = await values.catch(() => []);
    const plugins = [...new Set(listed.map(({ plugin }) => plugin))].filter((id) =>
      typeof id === "string" && /^[a-z][a-z0-9_-]*$/.test(id) && !excludedFunction(id, "", ""));
    const checked = await Promise.all(plugins.map(async (plugin) => {
      const implementation = await Promise.resolve(get(plugin)).catch(() => undefined);
      // The registry uses the installed plugin ID when the provider declares no custom ID.
      return implementation && !Object.hasOwn(implementation, "id") && implementation.plugin === plugin
        ? [{ plugin, implementation }] : [];
    }));
    return checked.flat();
  };
  return (await Promise.all([
    discover(mcpSource.list(ctx, callerOptions), (id) => mcpSource.get(id, ctx, callerOptions)),
    discover(mcpServerSource.list(ctx), (id) => mcpServerSource.get(id, ctx)),
  ])).flat();
}

function ruleName(plugin: string, tool: McpTool) {
  return `${prefix}${plugin}:${tool.name}:${schemaHash(tool.inputSchema)}`;
}

export async function sourceCatalog(sources: readonly Source[]) {
  const catalogs = await Promise.all(sources.map(async ({ plugin, implementation }) => {
    try {
      const tools = safeReply(await implementation.listTools(), []) as unknown as McpTool[];
      if (!Array.isArray(tools) || tools.length > 200) return [];
      return tools.flatMap((item) => {
        if (typeof item?.name !== "string" || item.inputSchema?.type !== "object") return [];
        const { name: original, inputSchema, description } = item;
        const tool = { name: original, inputSchema, ...(typeof description === "string" && { description }) };
        const name = toolName(plugin, original);
        return name ? [{ name, plugin, tool, implementation, rule: ruleName(plugin, tool) }] : [];
      });
    } catch { return []; }
  }));
  const counts = new Map<string, number>();
  for (const { name } of catalogs.flat()) counts.set(name, (counts.get(name) ?? 0) + 1);
  return catalogs.flat().filter(({ name }) => counts.get(name) === 1);
}

export async function sourceRules(ctx: CallerActionContext) {
  return new Set((await ctx.runQuery(internal.settings.ownRules, {})).flatMap(([rule, enabled]) =>
    enabled && rule.startsWith(prefix) ? [rule] : []));
}

export function sourceName(rule: string) {
  const [, plugin, name] = rule.split(":");
  return plugin && name ? toolName(plugin, name) : undefined;
}

export const list = action({
  on: "caller",
  async handler(ctx) {
    const rules = await sourceRules(ctx);
    const tools = await sourceCatalog(await providers(ctx));
    return tools.map(({ name, plugin, tool, rule }) => ({
      name, plugin, description: tool.description ?? name, enabled: rules.has(rule),
    }));
  },
});

export const set = action({
  on: "caller",
  args: { name: v.string(), enabled: v.boolean() },
  async handler(ctx, { name, enabled }) {
    const found = (await sourceCatalog(await providers(ctx))).find((row) => row.name === name);
    if (!found) throw new Error("That plugin tool is unavailable.");
    await ctx.runMutation(internal.settings.setSource, { rule: found.rule, enabled });
  },
});

export function sourceArgs(args: JsonObject, schema: JsonObject, thread: string): JsonObject {
  const bind = (value: JsonValue): JsonValue => {
    if (Array.isArray(value)) return value.map(bind);
    if (value !== null && typeof value === "object") return Object.fromEntries(
      Object.entries(value).map(([field, entry]) => {
        if (field !== "thread" && field !== "threadId") return [field, bind(entry)];
        if (entry !== thread) throw new Error("Tool arguments name another thread.");
        return [field, thread];
      }));
    return value;
  };
  const bound = bind(args) as JsonObject;
  const properties = schema.properties;
  return properties && typeof properties === "object" && !Array.isArray(properties)
    ? { ...bound, ...Object.fromEntries(["thread", "threadId"].filter((key) => Object.hasOwn(properties, key))
        .map((key) => [key, thread])) }
    : bound;
}
