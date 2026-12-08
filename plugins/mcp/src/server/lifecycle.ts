import { hook } from "@tokamaq/sdk";
import { api as ai } from "plugin:ai/server";
import { internal } from "./_generated/internal";
import { enabledTools, toCatalog } from "./catalog";
import { grantLifetime, mintGrant, publicFunctions, revokeGrant, unavailable } from "./core";
import { registeredServers, saveOutcomes } from "./servers";
import { newToken, tokenHash } from "./token";

export const openTurn = hook(ai.turn.points.mcpStart, {
  async before(ctx, turn) {
    let grant: string | undefined;
    let hash: string | undefined;
    try {
      if (!ctx.call.threadId || ctx.call.threadId !== turn.threadId)
        return { ...turn, notice: "MCP unavailable: the turn has no caller thread." };
      grant = await mintGrant(ctx);
      const url = await ctx.runAction(internal.sessions.endpoint, {});
      if (!url) throw new Error("No embedded Runner endpoint");
      const token = newToken();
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
        hash, tools, threadId: turn.threadId, turnId: turn.turnId, folder: turn.folder,
        expiresAt: Date.now() + grantLifetime,
      });
      return { ...turn, notice: "notice" in registration ? registration.notice : undefined,
        session: { url, token, grant, servers: registration.servers } };
    } catch (cause) {
      if (grant) await revokeGrant(ctx, grant).catch(() => {});
      if (hash) await ctx.runMutation(internal.sessions.drop, { hash }).catch(() => {});
      return { ...turn, notice: unavailable(cause) };
    }
  },
});

export const closeTurn = hook(ai.turn.points.mcpEnd, {
  async before(ctx, session) {
    if (!session) return session;
    const { token, grant, calls } = session;
    const hash = tokenHash(token);
    const revoke = revokeGrant(ctx, grant).catch(() => {});
    if (calls.length) {
      const events = calls.map(({ server, tool, ok }) => ({ tool: `${server}: ${tool}`, ok }));
      await Promise.all([
        ctx.runMutation(internal.activity.recordExternal, { hash, calls: events }).catch(() => {}),
        saveOutcomes(ctx, calls).catch(() => {}),
      ]);
    }
    await Promise.all([revoke, ctx.runMutation(internal.sessions.drop, { hash }).catch(() => {})]);
    return session;
  },
});
