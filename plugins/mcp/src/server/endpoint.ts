import { httpAction, isFailure } from "@tokamaq/sdk";
import { internal } from "./_generated/internal";
import { callPublic } from "./core";
import { dispatchMcp } from "./protocol";
import { reasons, refused } from "./failures";
import { bindThreadArguments } from "./thread-arguments";
import { isTaskTool } from "./task-tools";
import { hostedTools } from "./hosted-tools";
import { tokenHash } from "./token";

const unauthorized = () =>
  new Response(null, {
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
    const hosted = async () => {
      const overrides = await ctx.runQuery(internal.settings.ownThreadOverrides, {
        threadId: session.threadId,
      });
      return hostedTools(
        await ctx.env("TOKAMAQ_CLOUD_MCP"),
        session.member,
        overrides,
        request.signal,
        async () => Boolean(await read()),
        async (row) => ctx.runAction(internal["hosted-login"].access, { name: row.name }),
      );
    };
    const cloud = session.turnId.startsWith("sandbox:");
    const available = async (enabled: typeof session) => {
      const current = await ctx.runQuery(internal.catalog.list, {});
      const snapshot = new Map(enabled.tools.map((tool) => [tool.originalName ?? tool.name, tool]));
      const tasks =
        enabled.tools.some(({ functionName }) => isTaskTool(functionName)) &&
        (await ctx.runQuery(internal.sessions.taskSessionEnabled, { turnId: enabled.turnId }));
      return current.flatMap((tool) => {
        if (!tasks && isTaskTool(tool.functionName)) return [];
        const saved = snapshot.get(tool.name);
        if (saved?.functionName !== tool.functionName || saved.kind !== tool.kind) return [];
        return [{ ...tool, name: saved.name, description: saved.description ?? tool.description }];
      });
    };
    return dispatchMcp(request, {
      async list() {
        const local = (await available(session)).map(({ name, description, inputSchema }) => ({
          name,
          description,
          inputSchema,
        }));
        const proxied = cloud
          ? await (await hosted()).list()
          : await ctx.runAction(internal.hub.listTools, { id: session.id }).catch(() => []);
        const names = new Set(local.map(({ name }) => name));
        return [
          ...local,
          ...(isFailure(proxied) ? [] : proxied.filter(({ name }) => !names.has(name))),
        ];
      },
      async call(name, args): Promise<import("./protocol").ToolResult> {
        const current = await read();
        if (!current) return { ok: false, error: "disabled" };
        const target = (await available(current)).find((tool) => tool.name === name);
        const record = (tool: string, reason?: string) =>
          ctx.runMutation(internal.activity.record, {
            hash, tool, ok: reason === undefined, ...(reason !== undefined && { reason }),
          }).catch(() => {});
        const failed = async (reason: string) => {
          await record(name, reason);
          return { ok: false, error: "failed", reason } as const;
        };
        if (!target) {
          const routed = cloud
            ? await (await hosted()).call(name, args)
            : await ctx
                .runAction(internal.hub.callTool, { id: current.id, name, args })
                .catch(() => ({ ok: false, error: "disabled" }) as const);
          const result = isFailure(routed) ? ({ ok: false, error: "disabled" } as const) : routed;
          if (result.ok) await record(name);
          else if (result.error === "disabled") await record("Unavailable tool", reasons.disabled);
          else return failed(result.reason ?? reasons.failed);
          return result;
        }
        let bound;
        try {
          bound = bindThreadArguments(target.validator, args, current.threadId);
        } catch {
          return failed(reasons.arguments);
        }
        try {
          const invocation = { name: target.functionName, args: bound };
          const value = await (target.kind === "query"
            ? ctx.runQuery(internal.invoke.read, invocation)
            : target.kind === "mutation"
              ? ctx.runMutation(internal.invoke.write, invocation)
              : callPublic(ctx, target.functionName, bound));
          if (isFailure(value)) return failed(refused(value.kind));
          await record(name);
          return { ok: true, value };
        } catch {
          // Other plugins may include arguments or credentials in their errors.
          return failed(reasons.failed);
        }
      },
    });
  },
});
