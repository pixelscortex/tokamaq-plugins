import { createApi, pluginOnly, v, type CallerActionContext, type FunctionReference } from "@tokamaq/sdk";
import { internal } from "./_generated/internal";
import { enabledTools, toCatalog } from "./catalog";
import { grantLifetime, mintGrant, publicFunctions, revokeGrant, unavailable } from "./core";
import { action } from "./functions";
import { registeredServers, saveOutcomes } from "./servers";
import { newToken, tokenHash } from "./token";

const ai = createApi<{ mcpTicket: {
  consume: FunctionReference<"mutation", { turnId: string; ticketHash: string }, boolean>;
} }>("ai");

export const openTurn = pluginOnly(action({
  on: "caller",
  args: { threadId: v.string(), turnId: v.string(), folder: v.string(), ticket: v.string() },
  async handler(ctx, { ticket, ...turn }) {
    let grant: string | undefined;
    let hash: string | undefined;
    try {
      if (!ctx.call.threadId || ctx.call.threadId !== turn.threadId)
        return { notice: "MCP unavailable: the turn has no caller thread." };
      if (!/^[a-f0-9]{64}$/.test(ticket) || !await ctx.runMutation(ai.mcpTicket.consume, {
        turnId: turn.turnId, ticketHash: tokenHash(ticket),
      })) return { notice: "MCP unavailable: the turn did not authorize a session." };
      await retryClosed(ctx).catch(() => {});
      grant = await mintGrant(ctx);
      const url = await ctx.runAction(internal.sessions.endpoint, {});
      if (!url) throw new Error("No embedded Runner endpoint");
      const token = newToken();
      const id = newToken();
      hash = tokenHash(token);
      const catalog = toCatalog(await publicFunctions(ctx));
      const rules = await ctx.runQuery(internal.settings.ownRules, {});
      const tools = enabledTools(catalog, new Map(rules.plugins), new Map(rules.functions)).map(({ name, functionName, kind }) => ({
        name, functionName, kind,
      }));
      const registration = await registeredServers(ctx).then(
        (servers) => ({ servers }),
        () => ({ servers: [], notice: "MCP could not read registered servers on this device." }),
      );
      await ctx.runMutation(internal.sessions.save, {
        id, grant, hash, tools, threadId: turn.threadId, turnId: turn.turnId, folder: turn.folder,
        expiresAt: Date.now() + grantLifetime,
      });
      return { id, notice: "notice" in registration ? registration.notice : undefined,
        session: { url, token, grant, servers: registration.servers } };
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
  args: {
    id: v.string(),
    calls: v.array(v.object({ server: v.string(), tool: v.string(), ok: v.boolean() })),
  },
  async handler(ctx, { id, calls }) {
    const row = await ctx.runQuery(internal.sessions.owned, { id });
    if (!row?.grant) return;
    await ctx.runMutation(internal.sessions.markClosed, { id });
    await revokeGrant(ctx, row.grant);
    if (!row.closed && calls.length) {
      const events = calls.map(({ server, tool, ok }) => ({ tool: `${server}: ${tool}`, ok }));
      await Promise.all([
        ctx.runMutation(internal.activity.recordExternal, { hash: row.hash, calls: events }).catch(() => {}),
        saveOutcomes(ctx, calls).catch(() => {}),
      ]);
    }
    await ctx.runMutation(internal.sessions.drop, { hash: row.hash });
  },
}));
