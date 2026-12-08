import { action, provide, type JsonObject, type JsonValue } from "@tokamaq/sdk";
import { mcpSource, type SourceTool } from "plugin:mcp/contracts";
import { api } from "plugin:mcp/server";

const list = action({
  on: "caller",
  handler: async (): Promise<SourceTool[]> => [{
    name: "echo",
    inputSchema: { type: "object", properties: { threadId: { type: "string" }, marker: { type: "string" } } },
  }],
});

const call = action({
  on: "caller",
  handler: async (ctx, input: { name: string; args: JsonObject }): Promise<JsonValue> =>
    ({ threadId: ctx.call.threadId ?? null, args: input.args }),
});

export const source = provide(mcpSource, { plugin: "mcp-source-fixture", listTools: list, callTool: call });

export const clientRefusal = action({
  on: "caller",
  async handler(ctx) {
    return {
      list: await ctx.runAction(api.listRegisteredTools, { server: "remote" }),
      call: await ctx.runAction(api.callRegisteredTool, { server: "remote", tool: "echo", args: {} }),
    };
  },
});
