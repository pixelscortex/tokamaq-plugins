import type { JsonObject } from "@tokamaq/sdk";
import type { PublicFunction, ValidatorDescription } from "./core";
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

export function toCatalog(functions: readonly PublicFunction[]): CatalogTool[] {
  const candidates = new Map<string, CatalogTool | null>();
  for (const fn of functions) {
    const parts = nameParts.exec(fn.name);
    if (!parts || fn.visibility !== "public") continue;
    const [, plugin, module] = parts;
    if (!plugin || !module || excludedFunction(plugin, module)) continue;
    if (typeof fn.description !== "string" || !fn.description.trim()) continue;
    if (typeof fn.tool !== "string" || !/^[A-Za-z][A-Za-z0-9_-]{0,39}$/.test(fn.tool)) continue;
    const name = `${plugin}__${fn.tool}`;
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
            description: fn.description,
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
