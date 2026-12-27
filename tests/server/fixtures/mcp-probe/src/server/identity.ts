import { mutation, v } from "@tokamaq/sdk";

export const record = mutation({
  args: { threadId: v.id("threads") },
  handler: (ctx) => ({ member: ctx.auth.user.id, device: ctx.auth.device.id, thread: ctx.call.threadId }),
});

export const broken = mutation({
  handler: () => { throw new Error("Upstream refused token=fixture-secret-value"); },
});
