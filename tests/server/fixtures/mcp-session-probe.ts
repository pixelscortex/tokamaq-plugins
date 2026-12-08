import { httpAction, v } from "@tokamaq/sdk";
import { internal } from "./_generated/internal";
import { internalQuery, query } from "./functions";

export const count = query({
  args: { turnId: v.string() },
  handler: async (ctx, { turnId }) => (await ctx.db.query("sessions")
    .withIndex("by_turn", (q) => q.eq("turnId", turnId)).collect()).length,
});


export const hasCaller = internalQuery({ handler: (ctx) => Boolean(ctx.call.user) });

export const grant = httpAction({
  path: "/grant-probe",
  async handler(ctx) {
    const signedIn = await ctx.runQuery(internal["session-probe"].hasCaller, {}).catch(() => false);
    return new Response(null, { status: signedIn ? 204 : 401 });
  },
});
