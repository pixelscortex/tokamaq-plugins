import { v } from "@tokamaq/sdk";
import { mutation } from "./_functions";
import { plugin } from "./_generated/plugin";

export const seedChild = mutation({
  args: { parentThreadId: v.id("threads"), childThreadId: v.id("threads"), messageId: v.id("messages") },
  async handler(ctx, { parentThreadId, childThreadId, messageId }) {
    await ctx.db.patch(childThreadId, { parentThreadId });
    await ctx.db.patch(messageId, { taskPrompt: true, status: "queued" });
  },
});

export const cancelPrompt = mutation({
  args: { parentThreadId: v.id("threads"), messageId: v.id("messages") },
  handler: (ctx, args) => ctx.runMutation(plugin.messages.stopTaskPrompt, args),
});

export const forgetParent = mutation({
  args: { threadId: v.id("threads") },
  handler: ({ db }, { threadId }) => db.delete(threadId),
});

export const changeCreator = mutation({
  args: { threadId: v.id("threads"), createdBy: v.string() },
  handler: ({ db }, { threadId, createdBy }) => db.patch(threadId, { createdBy }),
});
