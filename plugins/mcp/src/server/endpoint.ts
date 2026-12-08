import { httpAction, isFailure } from "@tokamaq/sdk";
import { internal } from "./_generated/internal";
import { toCatalog } from "./catalog";
import { callPublic, publicFunctions } from "./core";
import { dispatchMcp } from "./protocol";
import { bindThreadArguments } from "./thread-arguments";
import { isTaskTool } from "./task-tools";
import { tokenHash } from "./token";

const unauthorized = () => new Response(null, {
  status: 401,
  headers: { "cache-control": "no-store", "www-authenticate": "Bearer" },
});

export const turn = httpAction({
  path: "/turn",
  async handler(ctx, request) {
    if (request.headers.has("origin")) return new Response(null, { status: 403 });
    const token = /^Bearer ([a-f0-9]{64})$/i.exec(request.headers.get("authorization") ?? "")?.[1];
    if (!token) return unauthorized();
    const hash = tokenHash(token);
    const read = () => ctx.runQuery(internal.sessions.admit, { hash });
    const session = await read().catch(() => null);
    if (!session) return unauthorized();
    const available = async (enabled: typeof session) => {
      const current = toCatalog(await publicFunctions(ctx));
      const snapshot = new Map(enabled.tools.map((tool) => [tool.name, tool]));
      const tasks = enabled.tools.some(({ functionName }) => isTaskTool(functionName)) &&
        await ctx.runQuery(internal.sessions.taskSessionEnabled, { turnId: enabled.turnId });
      return current.filter(({ name, functionName, kind }) => {
        if (!tasks && isTaskTool(functionName)) return false;
        const tool = snapshot.get(name);
        return tool?.functionName === functionName && tool.kind === kind;
      });
    };
    return dispatchMcp(request, {
      async list() {
        const local = (await available(session)).map(({ name, description, inputSchema }) => ({ name, description, inputSchema }));
        const proxied = await ctx.runAction(internal.hub.listTools, { id: session.id }).catch(() => []);
        const names = new Set(local.map(({ name }) => name));
        return [...local, ...(isFailure(proxied) ? [] : proxied.filter(({ name }) => !names.has(name)))];
      },
      async call(name, args): Promise<import("./protocol").ToolResult> {
        const current = await read();
        if (!current) return { ok: false, error: "disabled" };
        const target = (await available(current)).find((tool) => tool.name === name);
        const record = (tool: string, ok: boolean) =>
          ctx.runMutation(internal.activity.record, { hash, tool, ok }).catch(() => {});
        if (!target) {
          const routed = await ctx.runAction(internal.hub.callTool, { id: current.id, name, args })
            .catch(() => ({ ok: false, error: "disabled" } as const));
          const result = isFailure(routed) ? { ok: false, error: "disabled" } as const : routed;
          await record(result.ok || result.error !== "disabled" ? name : "Unavailable tool", result.ok);
          return result;
        }
        try {
          const bound = bindThreadArguments(target.validator, args, current.threadId);
          const invocation = { name: target.functionName, args: bound };
          const value = await (target.kind === "query"
            ? ctx.runQuery(internal.invoke.read, invocation)
            : target.kind === "mutation"
              ? ctx.runMutation(internal.invoke.write, invocation)
              : callPublic(ctx, target.functionName, bound));
          if (!isFailure(value)) {
            await record(name, true);
            return { ok: true, value };
          }
        } catch {
          // Other plugins may include arguments or credentials in their errors.
        }
        await record(name, false);
        return { ok: false, error: "failed" };
      },
    });
  },
});
