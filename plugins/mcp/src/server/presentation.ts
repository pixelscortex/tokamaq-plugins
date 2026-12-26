import { point, v, type ActionContext } from "@tokamaq/sdk";
import type { internal } from "./_generated/internal";
import { internalQuery } from "./functions";
import { maxToolName, type CatalogTool } from "./catalog";

const entry = v.object({ functionName: v.string(), name: v.string(), description: v.string() });

export const customize = internalQuery({
  args: { tools: v.array(entry) },
  handler: (ctx, args) => point(ctx, "tools", args),
});

type Presentation = { functionName: string; name: string; description: string };

// Run once per session so CLI approvals, tools/list and tools/call agree.
// Treat even the query's return value as untrusted. Only the original catalog
// supplies dispatch targets, kinds, validators and permission decisions.
export async function sessionTools(
  ctx: Pick<ActionContext, "runQuery">,
  reference: typeof internal.presentation.customize,
  allowed: CatalogTool[],
) {
  if (!allowed.length) return [];
  const tools = allowed.map(({ functionName, name, description }) => ({ functionName, name, description }));
  const result = await ctx.runQuery(reference, { tools });
  return projectTools(allowed, result.tools);
}

export function projectTools(allowed: CatalogTool[], edits: Presentation[]) {
  const byFunction = new Map(allowed.map((tool) => [tool.functionName, tool]));
  const originalNames = new Set(allowed.map((tool) => tool.name));
  const used = new Set<string>();
  return edits.flatMap(({ functionName, name, description }) => {
    const tool = byFunction.get(functionName);
    if (!tool || !description.trim() || description.length > 1024) return [];
    if (name.length > maxToolName || !/^[A-Za-z0-9_-]+$/.test(name) ||
        !name.startsWith(tool.plugin + "__") || name === tool.plugin + "__" ||
        (name !== tool.name && originalNames.has(name)) || used.has(name)) return [];
    used.add(name);
    byFunction.delete(functionName);
    return [{
      functionName, kind: tool.kind, name,
      ...(name !== tool.name && { originalName: tool.name }),
      ...(description !== tool.description && { description }),
    }];
  });
}
