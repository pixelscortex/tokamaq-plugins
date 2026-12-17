import { runner, createApi, pluginOnly, v, type FunctionReference } from "@tokamaq/sdk";
import { internal } from "./_generated/internal";
import { enabledTools, toCatalog } from "./catalog";
import { grantLifetime, publicFunctions, unavailable } from "./core";
import { recoverClosed } from "./recovery";
import { newToken, tokenHash } from "./token";
import { stopHub } from "./hub";
import { hasTaskTools, isTaskTool } from "./task-tools";
import { filterPluginTools } from "./thread-overrides";

const ai = createApi<{ "task-data": { isChild: FunctionReference<"query", Record<string, never>, boolean> } }>("ai");


export const openTurn = pluginOnly(runner.action({
  args: { threadId: v.string(), turnId: v.string(), ticket: v.string(), agentId: v.string() },
  async handler(ctx, { ticket, agentId, threadId, turnId }) {
    await recoverClosed(ctx, internal.sessions);
    const id = newToken();
    const token = newToken();
    const hash = tokenHash(token);
    let reserved = false;
    let grant: string | undefined;
    let expiresAt = Date.now() + grantLifetime;
    try {
      if (!ctx.call.threadId || ctx.call.threadId !== threadId)
        return { notice: "MCP unavailable: the turn has no caller thread." };
      if (!/^[a-f0-9]{64}$/.test(ticket))
        return { notice: "MCP unavailable: the turn did not authorize a session." };
      if (process.platform === "win32" && agentId === "claude")
        return { notice: "MCP unavailable: Claude requires private turn files, which are not supported on Windows." };
      if (!await ctx.runQuery(internal.settings.isEnabled, {})) return {};
      const url = await ctx.runAction(internal.sessions.endpoint, {});
      if (!url) return { notice: "MCP unavailable: this Runner is connected to a hosted Server." };
      const catalog = toCatalog(await publicFunctions(ctx));
      const [rules, overrides, child] = await Promise.all([
        ctx.runQuery(internal.settings.ownRules, {}),
        ctx.runQuery(internal.settings.ownThreadOverrides, { threadId: threadId }),
        ctx.runQuery(ai["task-data"].isChild, {}),
      ]);
      const enabled = filterPluginTools(enabledTools(catalog, new Map(rules)), overrides);
      const canDelegate = !child && hasTaskTools(enabled);
      const tools = enabled
        .filter(({ functionName }) => functionName.startsWith("ai/child:")
          ? child
          : canDelegate || !isTaskTool(functionName))
        .map(({ name, functionName, kind }) => ({ name, functionName, kind }));
      reserved = await ctx.runMutation(internal.sessions.reserve, {
        id, hash, tools, threadId, turnId, expiresAt, ticketHash: tokenHash(ticket),
      });
      if (!reserved) return { notice: "MCP unavailable: the turn did not authorize a session." };
      grant = await ctx.runAction(internal.sessions.issue, {id});
      expiresAt = Date.now() + grantLifetime;
      if (!await ctx.runMutation(internal.sessions.attachGrant, { id, grant, expiresAt, closing: false }))
        throw new Error("The turn closed before its MCP session was ready");
      return { id, session: { url, token, grant, tools: tools.map(({ name }) => name) } };
    } catch (cause) {
      if (reserved) await ctx.runMutation(internal.sessions.markClosed, { id }).catch(() => {});
      if (grant) {
        try {
          await ctx.runAction(internal.sessions.release, {grant});
        } catch {
          await ctx.runMutation(internal.sessions.attachGrant, { id, grant, expiresAt, closing: true }).catch(() => {});
          return { notice: unavailable(cause) };
        }
      }
      if (reserved) await ctx.runMutation(internal.sessions.drop, { hash }).catch(() => {});
      return { notice: unavailable(cause) };
    }
  },
}));

export const closeTurn = pluginOnly(runner.action({
  args: { id: v.string() },
  async handler(ctx, { id }) {
    try {
      stopHub(ctx, id);
      await ctx.runMutation(internal.sessions.markClosed, { id });
    } finally {
      await recoverClosed(ctx, internal.sessions);
    }
  },
}));
