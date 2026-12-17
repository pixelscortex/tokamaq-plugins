// Copied into the scratch AI build only. Exercise the real private Runner
// mutations and publication barrier without starting a vendor CLI.
import { runner, v } from "@tokamaq/sdk";
import { internal } from "./_generated/internal";
import { progressFields } from "./schema";

export const publish = runner.action({
  args: { turnId: v.id("turns"), text: v.optional(v.string()), ...progressFields },
  async handler(ctx, args) {
    await ctx.runMutation(internal.output.save, args);
    await ctx.flushPublications();
    return null;
  },
});

const sessionKey = { threadId: v.id("threads"), turnId: v.id("turns") };

export const remember = runner.action({
  args: { ...sessionKey, sessionId: v.string() },
  handler: (ctx, args) => ctx.runMutation(internal.output.rememberSession, args),
});

export const session = runner.action({
  args: sessionKey,
  handler: async (ctx, args) => (await ctx.runQuery(internal.output.session, args))?.sessionId ?? null,
});
