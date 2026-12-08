import { pluginOnly, v } from "@tokamaq/sdk";
import { isSendersDevice } from "../shared/turn-shared";
import { internalMutation, mutation } from "./_functions";

export const issue = internalMutation({
  args: { turnId: v.id("turns"), ticketHash: v.string() },
  async handler(ctx, { turnId, ticketHash }) {
    const turn = await ctx.db.get(turnId);
    if (!turn || turn.state !== "running" || !isSendersDevice(turn, ctx.auth)) return;
    await ctx.db.patch(turnId, { mcpTicketHash: ticketHash });
  },
});

export const clear = internalMutation({
  args: { turnId: v.id("turns") },
  async handler(ctx, { turnId }) {
    const turn = await ctx.db.get(turnId);
    if (turn?.mcpTicketHash && isSendersDevice(turn, ctx.auth))
      await ctx.db.patch(turnId, { mcpTicketHash: "" });
  },
});

// An explicit dependency can call a plugin-only function, but only AI can issue a ticket.
export const consume = pluginOnly(mutation({
  args: { turnId: v.id("turns"), ticketHash: v.string() },
  async handler(ctx, { turnId, ticketHash }) {
    const turn = await ctx.db.get(turnId);
    if (!turn || turn.state !== "running" || turn.threadId !== ctx.call.threadId ||
        !isSendersDevice(turn, ctx.auth) || turn.mcpTicketHash !== ticketHash) return false;
    await ctx.db.patch(turnId, { mcpTicketHash: "" });
    return true;
  },
}));
