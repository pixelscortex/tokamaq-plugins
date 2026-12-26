import { mutation, v } from "@tokamaq/sdk";

export const record = mutation({
  description: "Record the calling member, device and thread.",
  args: { threadId: v.id("threads") },
  handler: (ctx) => ({ member: ctx.auth.user.id, device: ctx.auth.device.id, thread: ctx.call.threadId }),
});
