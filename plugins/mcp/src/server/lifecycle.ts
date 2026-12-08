import { createApi, pluginOnly, v, type CallerActionContext, type FunctionReference } from "@tokamaq/sdk";
import { internal } from "./_generated/internal";
import { enabledTools, toCatalog } from "./catalog";
import { grantLifetime, mintGrant, publicFunctions, revokeGrant, unavailable } from "./core";
import { action } from "./functions";
import { newToken, tokenHash } from "./token";

const ai = createApi<{ mcpTicket: {
  consume: FunctionReference<"mutation", { turnId: string; ticketHash: string }, boolean>;
} }>("ai");

export const openTurn = pluginOnly(action({
  on: "caller",
  args: { threadId: v.string(), turnId: v.string(), folder: v.string(), ticket: v.string(), agentId: v.string() },
  async handler(ctx, { ticket, agentId, ...turn }) {
    let grant: string | undefined;
    let hash: string | undefined;
    try {
      if (!ctx.call.threadId || ctx.call.threadId !== turn.threadId)
        return { notice: "MCP unavailable: the turn has no caller thread." };
      if (!/^[a-f0-9]{64}$/.test(ticket) || !await ctx.runMutation(ai.mcpTicket.consume, {
        turnId: turn.turnId, ticketHash: tokenHash(ticket),
      })) return { notice: "MCP unavailable: the turn did not authorize a session." };
      await retryClosed(ctx).catch(() => {});
      if (process.platform === "win32" && agentId === "claude")
        return { notice: "MCP unavailable: Claude requires private turn files, which are not supported on Windows." };
      grant = await mintGrant(ctx);
      const url = await ctx.runAction(internal.sessions.endpoint, {});
      if (!url) throw new Error("No embedded Runner endpoint");
      const token = newToken();
      const id = newToken();
      hash = tokenHash(token);
      const catalog = toCatalog(await publicFunctions(ctx));
      const rules = await ctx.runQuery(internal.settings.ownRules, {});
      const tools = enabledTools(catalog, new Map(rules)).map(({ name, functionName, kind }) => ({
        name, functionName, kind,
      }));
      await ctx.runMutation(internal.sessions.save, {
        id, grant, hash, tools, threadId: turn.threadId, turnId: turn.turnId, folder: turn.folder,
        expiresAt: Date.now() + grantLifetime,
      });
      return { id, session: { url, token, grant, tools: tools.map(({ name }) => name) } };
    } catch (cause) {
      if (grant) await revokeGrant(ctx, grant).catch(() => {});
      if (hash) await ctx.runMutation(internal.sessions.drop, { hash }).catch(() => {});
      return { notice: unavailable(cause) };
    }
  },
}));

async function retryClosed(ctx: CallerActionContext) {
  const rows = await ctx.runQuery(internal.sessions.closedForCaller, {});
  for (const { id, grant, hash } of rows) {
    if (!id || !grant) continue;
    await revokeGrant(ctx, grant);
    await ctx.runMutation(internal.sessions.drop, { hash });
  }
}

export const closeTurn = pluginOnly(action({
  on: "caller",
  args: { id: v.string() },
  async handler(ctx, { id }) {
    const row = await ctx.runQuery(internal.sessions.owned, { id });
    if (!row?.grant) return;
    await ctx.runMutation(internal.sessions.markClosed, { id });
    await revokeGrant(ctx, row.grant);
    await ctx.runMutation(internal.sessions.drop, { hash: row.hash });
  },
}));
