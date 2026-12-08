import type { JsonObject, JsonValue } from "@tokamaq/sdk";
import type { McpTool } from "./protocol";
import { tokenHash } from "./token";

const encoder = new TextEncoder();
const limits = { definition: 16 * 1024, description: 4 * 1024, schemaDepth: 32, schemaNodes: 2000 };

export const toolProblems = {
  definition: "A tool definition exceeded 16 KiB.",
  description: "A tool description exceeded 4 KiB.",
  schema: "A tool schema exceeded 32 levels or 2,000 nodes.",
  listSize: "The tool list exceeded 1 MiB.",
  paging: "The server repeated a tool-list cursor.",
} as const;

export function schemaBudget(value: unknown, maxDepth = limits.schemaDepth, maxNodes = limits.schemaNodes) {
  const queue = [{ value, depth: 1 }];
  let nodes = 0;
  while (queue.length) {
    const { value, depth } = queue.pop()!;
    if (++nodes > maxNodes || depth > maxDepth) return false;
    if (value && typeof value === "object") {
      const children = Object.values(value);
      if (nodes + queue.length + children.length > maxNodes) return false;
      for (const child of children) queue.push({ value: child, depth: depth + 1 });
    }
  }
  return true;
}

export function definitionBudget(tool: { inputSchema: unknown; description?: string; outputSchema?: unknown }) {
  if (!schemaBudget(tool.inputSchema) || tool.outputSchema !== undefined && !schemaBudget(tool.outputSchema))
    return { problem: toolProblems.schema } as const;
  if (!schemaBudget(tool, limits.schemaDepth + 1, limits.schemaNodes * 4))
    return { problem: toolProblems.definition } as const;
  if (tool.description !== undefined && encoder.encode(tool.description).length > limits.description)
    return { problem: toolProblems.description } as const;
  const size = encoder.encode(JSON.stringify(tool)).length;
  return size > limits.definition ? { problem: toolProblems.definition } as const : { size };
}

function canonical(value: JsonValue): JsonValue {
  if (Array.isArray(value)) return value.map(canonical);
  if (value !== null && typeof value === "object")
    return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
      .map(([key, item]) => [key, canonical(item)]));
  return value;
}

export function schemaHash(schema: JsonObject) {
  if (!schemaBudget(schema)) throw new Error(toolProblems.schema);
  return tokenHash(JSON.stringify(canonical(schema)));
}

export function toolFingerprint(tool: McpTool) {
  return tokenHash(JSON.stringify([tool.name, tool.description ?? null, schemaHash(tool.inputSchema)]));
}

export function toolDescription(description: string) {
  return description.replace(/[\p{Cc}\p{Cf}]/gu, "");
}
