import { sessionTools } from "./presentation";
import { pluginOnly, v } from "@tokamaq/sdk";
import { action, internalMutation } from "./functions";
import { internal } from "./_generated/internal";
import { enabledTools, toCatalog } from "./catalog";
import { turnEndpoint } from "./core";
import { filterPluginTools } from "./thread-overrides";
import { newToken, tokenHash } from "./token";
import { recoverClosed } from "./recovery";
import { tool } from "./schema";

// A sandbox lease is random, never part of a public job view. Re-check the
// live job as this member/device before granting access to thread tools.
export const openCloud = pluginOnly(
  action({
    args: { threadId: v.string(), lease: v.string() },
    async handler(ctx, { threadId, lease }) {
      if (
        ctx.call.threadId !== threadId ||
        (await ctx.functions.call("sandbox/worker:authorizeMcp", { threadId, lease })) !== true
      )
        throw new Error("No running job for this thread.");
      await recoverClosed(ctx, internal.sessions);
      if (!(await ctx.runQuery(internal.settings.isEnabled, {}))) return null;
      const url = await turnEndpoint(ctx);
      if (!url?.startsWith("https://")) return null;
      const rules = await ctx.runQuery(internal.settings.ownRules, {});
      const overrides = await ctx.runQuery(internal.settings.ownThreadOverrides, { threadId });
      // A remote process cannot exercise desktop actions or launch other jobs.
      const allowed = filterPluginTools(
        enabledTools(toCatalog(await ctx.functions.list()), new Map(rules)),
        overrides,
      )
        .filter((t) => t.kind === "query" && !t.crossThread);
      const tools = await sessionTools(ctx, internal.presentation.customize, allowed);
      const token = newToken(),
        id = newToken(),
        ttl = 2 * 60 * 60_000;
      const grant = await ctx.callerGrant.mint(ttl);
      try {
        await ctx.runMutation(internal.cloud.record, {
          id,
          hash: tokenHash(token),
          threadId,
          tools,
          grant,
          expiresAt: Date.now() + ttl,
        });
        return { id, url, token, grant };
      } catch (error) {
        await ctx.callerGrant.revoke(grant);
        throw error;
      }
    },
  }),
);
export const record = internalMutation({
  args: {
    id: v.string(),
    hash: v.string(),
    threadId: v.string(),
    tools: v.array(tool),
    grant: v.string(),
    expiresAt: v.number(),
  },
  async handler(ctx, args) {
    await ctx.db.insert("sessions", {
      ...args,
      member: ctx.auth.user.id,
      device: ctx.auth.device.id,
      turnId: "sandbox:" + args.id,
    });
    return null;
  },
});
export const closeCloud = pluginOnly(
  action({
    args: { id: v.string() },
    async handler(ctx, { id }) {
      await ctx.runMutation(internal.sessions.markClosed, { id });
      // A delegated worker can close the token immediately, but the host
      // restricts it to revoking its own grant. Keep closed MCP grants for
      // recovery under the issuing device on the next signed-in action.
      await recoverClosed(ctx, internal.sessions);
      return null;
    },
  }),
);
