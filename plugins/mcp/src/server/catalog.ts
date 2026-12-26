import type { ActionContext, JsonObject } from "@tokamaq/sdk";
import { mcp } from "../contracts";
import { publicFunctions, type PublicFunction, type ValidatorDescription } from "./core";
import { internalQuery } from "./functions";
import { crossThreadQueries, excludedFunction } from "./excluded-functions";
import { isThreadId, threadArgument } from "./thread-arguments";
import type { McpTool } from "./protocol";

const nameParts = /^([a-zA-Z0-9_-]+)\/([a-zA-Z0-9_-]+):([a-zA-Z0-9_-]+)$/;
// Claude prefixes catalog names with mcp__tokamaq__. Leave room for it within 64 characters.
export const maxToolName = 64 - "mcp__tokamaq__".length;

export interface CatalogTool extends McpTool {
  readonly description: string;
  readonly plugin: string;
  readonly functionName: string;
  readonly kind: PublicFunction["kind"];
  readonly validator: ValidatorDescription;
  readonly crossThread: boolean;
}

function schemaFor(shape: ValidatorDescription, topLevel = false): JsonObject | undefined {
  switch (shape.kind) {
    case "string":
    case "number":
    case "boolean":
    case "null":
      return { type: shape.kind };
    case "any":
      return {};
    case "id":
      return { type: "string" };
    case "literal":
      return { const: shape.value };
    case "array": {
      const items = schemaFor(shape.item);
      return items && { type: "array", items };
    }
    case "union": {
      const anyOf = shape.members.map((member) => schemaFor(member));
      return anyOf.length && anyOf.every((schema) => schema !== undefined) ? { anyOf } : undefined;
    }
    case "object": {
      const fields: [string, JsonObject][] = [];
      const required: string[] = [];
      for (const [name, field] of Object.entries(shape.fields)) {
        const optional = field.kind === "optional";
        const schema = schemaFor(optional ? field.inner : field);
        if (!schema) return;
        fields.push([name, schema]);
        if (!optional && !isThreadId(topLevel ? threadArgument(name, field) : field)) required.push(name);
      }
      return {
        type: "object",
        properties: Object.fromEntries(fields),
        required,
        additionalProperties: false,
      };
    }
    default:
      return undefined;
  }
}

/** What one plugin registered, as the contract delivers it: `run` is the function's qualified name. */
export interface Registered {
  readonly plugin: string;
  readonly tools: Readonly<Record<string, { readonly description: string; readonly run: string }>>;
}

type Reader = Pick<ActionContext, "functions"> & Parameters<typeof mcp.get>[1];

async function registrations(ctx: Reader, functions: readonly PublicFunction[]): Promise<Registered[]> {
  const plugins = [...new Set(functions.flatMap(({ name }) => name.split("/")[0] ?? []))];
  const found = await Promise.all(plugins.map(async (plugin) => ({ plugin, tools: await mcp.get(plugin, ctx) })));
  // Contracts let a provider name its own id. Tools must belong to the plugin that registered them.
  return found.flatMap(({ plugin, tools }) => tools && !Object.hasOwn(tools, "id") ? [{ plugin, tools }] : []);
}

export async function readCatalog(ctx: Reader): Promise<CatalogTool[]> {
  const functions = await publicFunctions(ctx);
  return toCatalog(functions, await registrations(ctx, functions));
}

/** For actions, which look contracts up on the member's device. */
export const list = internalQuery({ handler: (ctx) => readCatalog(ctx) });

export function toCatalog(functions: readonly PublicFunction[], registered: readonly Registered[]): CatalogTool[] {
  const offered = new Map<string, { tool: string; description: string }>();
  for (const { plugin, tools } of registered) {
    for (const [tool, entry] of Object.entries(tools)) {
      if (typeof entry?.run !== "string" || !entry.run.startsWith(plugin + "/") || offered.has(entry.run)) continue;
      offered.set(entry.run, { tool, description: entry.description });
    }
  }
  const candidates = new Map<string, CatalogTool | null>();
  for (const fn of functions) {
    const parts = nameParts.exec(fn.name);
    if (!parts || fn.visibility !== "public") continue;
    const [, plugin, module] = parts;
    if (!plugin || !module || excludedFunction(plugin, module)) continue;
    const entry = offered.get(fn.name);
    if (!entry || !/^[A-Za-z][A-Za-z0-9_-]{0,39}$/.test(entry.tool)) continue;
    const { description } = entry;
    if (typeof description !== "string" || !description.trim() || description.length > 1024) continue;
    const name = `${plugin}__${entry.tool}`;
    if (name.length > maxToolName || fn.args.kind !== "object") continue;
    const inputSchema = schemaFor(fn.args, true);
    if (!inputSchema) continue;
    candidates.set(
      name,
      candidates.has(name)
        ? null
        : {
            name,
            plugin,
            functionName: fn.name,
            kind: fn.kind,
            description,
            inputSchema,
            validator: fn.args,
            crossThread: fn.kind === "query" && crossThreadQueries.has(fn.name),
          },
    );
  }
  return [...candidates.values()].filter((tool) => tool !== null);
}

export function enabledTools(
  catalog: readonly CatalogTool[],
  functions: ReadonlyMap<string, boolean>,
): CatalogTool[] {
  return catalog.filter((tool) => functions.get(tool.functionName) !== false);
}
