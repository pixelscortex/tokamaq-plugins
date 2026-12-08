import { v } from "@tokamaq/sdk";
import { query } from "./functions";

export const count = query({
  args: { turnId: v.string() },
  handler: async (ctx, { turnId }) => (await ctx.db.query("sessions")
    .withIndex("by_turn", (q) => q.eq("turnId", turnId)).collect()).length,
});
