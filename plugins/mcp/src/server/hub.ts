import { pluginOnly, v, type CallerActionContext } from "@tokamaq/sdk";
import { internal } from "./_generated/internal";
import { action, internalAction } from "./functions";
import type { McpTool, ToolResult } from "./protocol";

type Hub = {
  ctx: CallerActionContext;
  folder: string;
  controller: AbortController;
};

const hubs = new Map<string, Hub>();

function ownHub(ctx: CallerActionContext, id: string) {
  const hub = hubs.get(id);
  if (hub && !hub.controller.signal.aborted && hub.ctx.auth.user.id === ctx.auth.user.id &&
      hub.ctx.auth.device.id === ctx.auth.device.id && hub.ctx.call.threadId === ctx.call.threadId)
    return hub;
}

export function stopHub(ctx: CallerActionContext, id: string) {
  ownHub(ctx, id)?.controller.abort();
}

export const hold = pluginOnly(action({
  on: "caller",
  args: { id: v.string() },
  async handler(ctx, { id }) {
    const folder = await ctx.runQuery(internal.sessions.hubFolder, { id });
    if (!folder || hubs.has(id) || ctx.signal.aborted || ctx.retiring?.aborted) return null;
    return ctx.withPrograms(async (stop, scoped) => {
      if (hubs.has(id) || ctx.signal.aborted || ctx.retiring?.aborted) return null;
      const controller = new AbortController();
      const entry: Hub = { ctx: scoped, folder, controller };
      const abort = () => controller.abort();
      const ended = new Promise<void>((resolve) => {
        controller.signal.addEventListener("abort", () => {
          if (hubs.get(id) === entry) hubs.delete(id);
          resolve();
        }, { once: true });
      });
      ctx.signal.addEventListener("abort", abort, { once: true });
      ctx.retiring?.addEventListener("abort", abort, { once: true });
      hubs.set(id, entry);
      try {
        await ended;
      } finally {
        if (hubs.get(id) === entry) hubs.delete(id);
        ctx.signal.removeEventListener("abort", abort);
        ctx.retiring?.removeEventListener("abort", abort);
        await stop().catch(() => {});
      }
      return null;
    });
  },
}));

export const ready = pluginOnly(action({
  on: "caller",
  args: { id: v.string() },
  handler: (ctx, { id }) => Boolean(ownHub(ctx, id)),
}));

export const listTools = internalAction({
  on: "caller",
  args: { id: v.string() },
  handler: (_ctx, _args): McpTool[] => [],
});

export const callTool = internalAction({
  on: "caller",
  args: { id: v.string(), name: v.string(), args: v.any() },
  handler: (_ctx, _args): ToolResult => ({ ok: false, error: "disabled" }),
});
