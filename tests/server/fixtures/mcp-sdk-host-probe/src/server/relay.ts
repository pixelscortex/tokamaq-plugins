import type {} from "@tokamaq/sdk/web";
import { httpAction } from "@tokamaq/sdk";
import { api } from "./_generated/api";

export const reach = httpAction({
  path: "/held",
  handler: async (ctx, request) => {
    const { key, mode } = await request.json();
    const start = Date.now();
    const result = await ctx.runAction(api.held.reach, { key, mode });
    return Response.json({ routedMs: Date.now() - start, result });
  },
});
