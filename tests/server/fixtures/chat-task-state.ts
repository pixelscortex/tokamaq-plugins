import { v } from "@tokamaq/sdk";
import { mutation } from "./_functions";

export const seedChild = mutation({
  args: { parentThreadId: v.id("threads"), childThreadId: v.id("threads"), messageId: v.id("messages") },
  async handler(ctx, { parentThreadId, childThreadId, messageId }) {
    await ctx.db.patch(childThreadId, { parentThreadId });
    await ctx.db.patch(messageId, { taskPrompt: true, status: "queued" });
  },
});
