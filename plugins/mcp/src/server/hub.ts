import { pluginOnly, v, type CallerActionContext, type JsonObject } from "@tokamaq/sdk";
import { internal } from "./_generated/internal";
import { action, internalAction } from "./functions";
import { toolDescription, toolFingerprint } from "./tool-definition";
import { authorization } from "./oauth-client";
import { providers, sourceArgs, sourceCatalog, sourceName, sourceRules } from "./sources";
import type { McpTool, ToolResult } from "./protocol";
import { approved, approvedNames, reconcile, reserved, reservedNames, serverError } from "./registered-tools";
import { registrations, type Registration, type RegistrationStore } from "./registration-store";
import { openUpstream, privateValues, problem, problems, safeReply, toolName, type Upstream } from "./upstream";

type Hub = {
  ctx: CallerActionContext;
  folder: string;
  active: boolean;
  controller: AbortController;
  store: RegistrationStore;
  snapshot: readonly Registration[];
  rules: ReadonlySet<string>;
  contributions?: ReturnType<typeof sourceCatalog>;
  clients: Map<string, Promise<Upstream>>;
};

const hubs = new Map<string, Hub>();

export function activeHubCount() {
  return hubs.size;
}

function ownHub(ctx: CallerActionContext, id: string) {
  const hub = hubs.get(id);
  if (hub && !hub.controller.signal.aborted && hub.ctx.auth.user.id === ctx.auth.user.id &&
      hub.ctx.auth.device.id === ctx.auth.device.id && hub.ctx.call.threadId === ctx.call.threadId)
    return hub;
}

export function stopHub(ctx: CallerActionContext, id: string) {
  ownHub(ctx, id)?.controller.abort();
}

export function disconnectClients(store: RegistrationStore, server: string) {
  for (const hub of hubs.values()) {
    if (hub.store.key !== store.key) continue;
    const opening = hub.clients.get(server);
    if (opening) void opening.then((conn) => conn.close(), () => {});
  }
}

export const hold = pluginOnly(action({
  on: "caller",
  args: { id: v.string() },
  async handler(ctx, { id }) {
    const folder = await ctx.runQuery(internal.sessions.hubFolder, { id });
    if (!folder || hubs.has(id) || ctx.signal.aborted || ctx.retiring?.aborted) return null;
    const [snapshot, rules] = await Promise.all([approved(ctx), sourceRules(ctx)]);
    return ctx.withPrograms(async (stop, scoped) => {
      if (hubs.has(id) || ctx.signal.aborted || ctx.retiring?.aborted) return null;
      const controller = new AbortController();
      const entry: Hub = { ctx: scoped, folder, active: false, controller, snapshot, rules, store: registrations(ctx), clients: new Map() };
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
    return hub ? [...approvedNames(hub.snapshot), ...[...hub.rules].flatMap((rule) => sourceName(rule) ?? [])] : null;
  },
}));

export const activate = pluginOnly(action({
  on: "caller",
  args: { id: v.string() },
  handler: (ctx, { id }) => {
    const hub = ownHub(ctx, id);
    if (!hub) return false;
    hub.active = true;
    return true;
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
    return now && !reserved(now.name, names) ? [{ before, now }] : [];
  });
}

function allowed(before: Registration, now: Registration, tool: McpTool) {
  const hash = toolFingerprint(tool);
  return Object.hasOwn(before.grants ?? {}, tool.name) && before.grants?.[tool.name] === hash &&
    Object.hasOwn(now.grants ?? {}, tool.name) && now.grants?.[tool.name] === hash;
}

async function sourceTools(ctx: CallerActionContext, hub: Hub) {
  if (!hub.rules.size) return [];
  const rules = await sourceRules(ctx);
  if (!hub.contributions) hub.contributions = providers(hub.ctx).then(sourceCatalog);
  return (await hub.contributions).filter(({ rule }) => hub.rules.has(rule) && rules.has(rule));
}

export const listTools = internalAction({
  on: "caller",
  args: { id: v.string() },
  async handler(ctx, { id }): Promise<McpTool[]> {
    const hub = ownHub(ctx, id);
    if (!hub?.active) return [];
    const [servers, sources] = await Promise.all([currentServers(ctx, hub), sourceTools(ctx, hub)]);
    const groups = await Promise.all(servers.map(async ({ before, now }) => {
      if (!Object.keys(now.grants ?? {}).length) return [];
      const conn = await connect(hub, now).catch(() => null);
      return conn?.tools.flatMap((tool) => {
        const name = toolName(now.name, tool.name);
        return name && allowed(before, now, tool) ? [{
          ...tool, name, ...(tool.description !== undefined && { description: toolDescription(tool.description) }),
        }] : [];
      }) ?? [];
    }));
    const tools = [...groups.flat(), ...sources.map(({ name, tool }) => ({ ...tool, name }))];
    const counts = new Map<string, number>();
    for (const { name } of tools) counts.set(name, (counts.get(name) ?? 0) + 1);
    return hub.controller.signal.aborted ? [] : tools.filter(({ name }) => counts.get(name) === 1);
  },
});

export const callTool = internalAction({
  on: "caller",
  args: { id: v.string(), name: v.string(), args: v.any() },
  async handler(ctx, { id, name, args }): Promise<ToolResult> {
    const hub = ownHub(ctx, id);
    if (!hub?.active || !approvedNames(hub.snapshot).includes(name) &&
        ![...hub.rules].some((rule) => sourceName(rule) === name)) return { ok: false, error: "disabled" };
    const candidates = (await currentServers(ctx, hub)).flatMap(({ before, now }) =>
      Object.keys(before.grants ?? {}).filter((tool) => toolName(now.name, tool) === name &&
        Object.hasOwn(now.grants ?? {}, tool)).map((tool) => ({ before, now, tool })));
    const sources = (await sourceTools(ctx, hub)).filter((row) => row.name === name);
    if (sources.length === 1 && !candidates.length && !hub.controller.signal.aborted && ctx.call.threadId) {
      const source = sources[0]!;
      try {
        const bound = sourceArgs(args as JsonObject, source.tool.inputSchema, ctx.call.threadId);
        return { ok: true, value: safeReply(await source.implementation.callTool({ name: source.tool.name, args: bound }), []) };
      } catch {
        return { ok: false, error: "failed" };
      }
    }
    if (candidates.length !== 1 || sources.length) return { ok: false, error: "disabled" };
    const { before, now, tool } = candidates[0]!;
    try {
      const conn = await connect(hub, now);
      const found = conn.tools.find(({ name }) => name === tool);
      const latest = (await hub.store.list()).find((server) => server.name === now.name && server.revision === now.revision);
      if (!found || !latest || !allowed(before, latest, found)) return { ok: false, error: "disabled" };
      return { ok: true, upstream: true, value: await conn.call(found, args as JsonObject, ctx.signal, privateValues(latest)) };
    } catch (error) {
      const reason = problem(error, problems.call);
      if (!hub.controller.signal.aborted && !ctx.signal.aborted) await serverError(hub.store, now, reason);
      return { ok: false, error: "failed", reason };
    }
  },
});
