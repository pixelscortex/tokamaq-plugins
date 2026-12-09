import { action, v } from "@tokamaq/sdk";
import { hooksFor } from "./turn-hooks";

export const phase = action({
  on: "caller",
  args: {
    threadId: v.id("threads"), turnId: v.string(), folder: v.string(),
    phase: v.union(v.literal("before"), v.literal("note"), v.literal("after")),
  },
  async handler(ctx, { phase, ...turn }) {
    const hooks = hooksFor(ctx, turn);
    const cancel = () => hooks.cancel("Caller disconnected");
    ctx.signal.addEventListener("abort", cancel, { once: true });
    try {
      const value = (await hooks[phase === "note" ? "notes" : phase]()) ?? null;
      return { value, notice: hooks.notice() ?? null };
    } finally {
      ctx.signal.removeEventListener("abort", cancel);
    }
  },
});
