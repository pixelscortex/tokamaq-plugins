import { pluginOnly, v, type CallerActionContext, type JsonObject } from "@tokamaq/sdk";
import { internal } from "./_generated/internal";
import { action, internalAction } from "./functions";
import { authorization } from "./oauth-client";
import type { McpTool, ToolResult } from "./protocol";
import { approved, approvedNames, reconcile, reservedNames, serverError } from "./registered-tools";
import { registrations, type Registration, type RegistrationStore } from "./registration-store";
import { openUpstream, privateValues, problem, problems, schemaHash, toolName, type Upstream } from "./upstream";

type Hub = {
  ctx: CallerActionContext;
  folder: string;
  controller: AbortController;
  store: RegistrationStore;
  snapshot: readonly Registration[];
  clients: Map<string, Promise<Upstream>>;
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
    const snapshot = await approved(ctx);
    return ctx.withPrograms(async (stop, scoped) => {
      if (hubs.has(id) || ctx.signal.aborted || ctx.retiring?.aborted) return null;
      const controller = new AbortController();
      const entry: Hub = { ctx: scoped, folder, controller, snapshot, store: registrations(ctx), clients: new Map() };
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
  handler: (ctx, { id }) => {
    const hub = ownHub(ctx, id);
    return hub ? approvedNames(hub.snapshot) : null;
  },
}));

function connect(hub: Hub, server: Registration) {
  const existing = hub.clients.get(server.name);
  if (existing) return existing;
  const opening = openUpstream(hub.ctx, server, hub.folder, hub.controller.signal,
    server.type === "http" ? authorization(hub.store, server) : undefined)
    .then(async (conn) => {
      await reconcile(hub.store, server, conn.tools);
      await serverError(hub.store, server, undefined);
      return conn;
    })
    .catch(async (error: unknown) => {
      await serverError(hub.store, server, problem(error, problems.list));
      throw error;
    });
  hub.clients.set(server.name, opening);
  return opening;
}

async function currentServers(ctx: CallerActionContext, hub: Hub) {
  const names = reservedNames(await ctx.functions.list());
  const current = await hub.store.list();
  return hub.snapshot.flatMap((before) => {
    const now = current.find((server) => server.name === before.name && server.revision === before.revision);
    return now && !names.has(now.name) ? [{ before, now }] : [];
  });
}

function allowed(before: Registration, now: Registration, tool: McpTool) {
  const hash = schemaHash(tool.inputSchema);
  return Object.hasOwn(before.grants ?? {}, tool.name) && before.grants?.[tool.name] === hash &&
    Object.hasOwn(now.grants ?? {}, tool.name) && now.grants?.[tool.name] === hash;
}

export const listTools = internalAction({
  on: "caller",
  args: { id: v.string() },
  async handler(ctx, { id }): Promise<McpTool[]> {
    const hub = ownHub(ctx, id);
    if (!hub) return [];
    const servers = await currentServers(ctx, hub);
    const groups = await Promise.all(servers.map(async ({ before, now }) => {
      if (!Object.keys(now.grants ?? {}).length) return [];
      const conn = await connect(hub, now).catch(() => null);
      return conn?.tools.flatMap((tool) => {
        const name = toolName(now.name, tool.name);
        return name && allowed(before, now, tool) ? [{ ...tool, name }] : [];
      }) ?? [];
    }));
    return hub.controller.signal.aborted ? [] : groups.flat();
  },
});

export const callTool = internalAction({
  on: "caller",
  args: { id: v.string(), name: v.string(), args: v.any() },
  async handler(ctx, { id, name, args }): Promise<ToolResult> {
    const hub = ownHub(ctx, id);
    if (!hub) return { ok: false, error: "disabled" };
    const candidates = (await currentServers(ctx, hub)).flatMap(({ before, now }) =>
      Object.keys(before.grants ?? {}).filter((tool) => toolName(now.name, tool) === name &&
        Object.hasOwn(now.grants ?? {}, tool)).map((tool) => ({ before, now, tool })));
    if (candidates.length !== 1) return { ok: false, error: "disabled" };
    const { before, now, tool } = candidates[0]!;
    try {
      const conn = await connect(hub, now);
      const found = conn.tools.find(({ name }) => name === tool);
      const latest = (await hub.store.list()).find((server) => server.name === now.name && server.revision === now.revision);
      if (!found || !latest || !allowed(before, latest, found)) return { ok: false, error: "disabled" };
      return { ok: true, upstream: true, value: await conn.call(tool, args as JsonObject, ctx.signal, privateValues(latest)) };
    } catch (error) {
      const reason = problem(error, problems.call);
      await serverError(hub.store, now, reason);
      return { ok: false, error: "failed", reason };
    }
  },
});
