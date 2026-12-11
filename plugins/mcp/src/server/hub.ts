import { pluginOnly, v, type CallerActionContext, type JsonObject } from "@tokamaq/sdk";
import { internal } from "./_generated/internal";
import { action, internalAction } from "./functions";
import { awaitCall, CallQueue } from "./call-queue";
import { toolDescription, toolFingerprint } from "./tool-definition";
import { authorization } from "./oauth-client";
import { providers, sourceArgs, sourceCatalog, sourceName, sourceRules } from "./sources";
import type { McpTool, ToolResult } from "./protocol";
import { approved, approvedNames, reconcile, reserved, reservedNames, serverError } from "./registered-tools";
import { registrations, type Registration, type RegistrationStore } from "./registration-store";
import { disabledNames, filterServers } from "./thread-overrides";
import { callMs, openUpstream, privateValues, problem, problems, safeReply, toolName, UpstreamError, type Upstream } from "./upstream";

type Hub = {
  ctx: CallerActionContext;
  folder: string;
  ready: boolean;
  active: boolean;
  controller: AbortController;
  store: RegistrationStore;
  snapshot: readonly Registration[];
  rules: ReadonlySet<string>;
  contributions?: ReturnType<typeof sourceCatalog>;
  clients: Map<string, Promise<Upstream>>;
  revisions: Map<string, AbortController>;
  queue: CallQueue;
};

type Starting = { ctx: CallerActionContext; controller: AbortController; hub?: Hub };
const hubs = new Map<string, Starting>();

export function activeHubCount() {
  return hubs.size;
}

function ownEntry(ctx: CallerActionContext, id: string) {
  const entry = hubs.get(id);
  if (entry && !entry.controller.signal.aborted && entry.ctx.auth.user.id === ctx.auth.user.id &&
      entry.ctx.auth.device.id === ctx.auth.device.id && entry.ctx.call.threadId === ctx.call.threadId)
    return entry;
}

function ownHub(ctx: CallerActionContext, id: string) {
  const hub = ownEntry(ctx, id)?.hub;
  return hub?.ready ? hub : undefined;
}

export function stopHub(ctx: CallerActionContext, id: string) {
  ownEntry(ctx, id)?.controller.abort();
}

export function disconnectClients(store: RegistrationStore, server: string, revision: string) {
  for (const { hub } of hubs.values()) {
    if (hub?.store.key === store.key && hub.snapshot.some((row) => row.name === server && row.revision === revision))
      hub.revisions.get(server)?.abort();
  }
}

export const hold = pluginOnly(action({
  on: "caller",
  args: { id: v.string() },
  async handler(ctx, { id }) {
    if (hubs.has(id) || ctx.signal.aborted || ctx.retiring?.aborted) return null;
    const controller = new AbortController();
    const entry: Starting = { ctx, controller };
    const abort = () => controller.abort();
    const ended = new Promise<void>((resolve) => {
      controller.signal.addEventListener("abort", () => {
        if (hubs.get(id) === entry) hubs.delete(id);
        resolve();
      }, { once: true });
    });
    hubs.set(id, entry);
    ctx.signal.addEventListener("abort", abort, { once: true });
    ctx.retiring?.addEventListener("abort", abort, { once: true });
    try {
      const folder = await ctx.runQuery(internal.sessions.hubFolder, { id });
      if (!folder || controller.signal.aborted) return null;
      const [allSnapshot, allRules, overrides] = await Promise.all([
        approved(ctx),
        sourceRules(ctx),
        ctx.call.threadId ? ctx.runQuery(internal.settings.ownThreadOverrides, { threadId: ctx.call.threadId }) : Promise.resolve([]),
      ]);
      const disabledPlugins = disabledNames(overrides, "plugin");
      const snapshot = filterServers(allSnapshot, overrides);
      const rules = new Set([...allRules].filter((rule) => !disabledPlugins.has(rule.split(":")[1] ?? "")));
      if (controller.signal.aborted) return null;
      return await ctx.withPrograms(async (stop, scoped) => {
        try {
          if (controller.signal.aborted) return null;
          const revisions = new Map(snapshot.map(({ name }) => [name, new AbortController()]));
          controller.signal.addEventListener("abort", () => {
            for (const revision of revisions.values()) revision.abort();
          }, { once: true });
          entry.hub = {
            ctx: scoped, folder, ready: false, active: false, controller, snapshot, rules, revisions,
            store: registrations(ctx), clients: new Map(), queue: new CallQueue(),
          };
          // Edits can commit between reading the snapshot and exposing the hub.
          const current = await entry.hub.store.list();
          if (controller.signal.aborted) return null;
          for (const server of snapshot) {
            if (!current.some(({ name, revision }) => name === server.name && revision === server.revision))
              revisions.get(server.name)?.abort();
          }
          entry.hub.ready = true;
          await ended;
          return null;
        } finally {
          controller.abort();
          await stop().catch(() => {});
        }
      });
    } finally {
      controller.abort();
      ctx.signal.removeEventListener("abort", abort);
      ctx.retiring?.removeEventListener("abort", abort);
    }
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
  const revision = hub.revisions.get(server.name);
  if (!revision || revision.signal.aborted) throw new UpstreamError(problems.call);
  const opening = openUpstream(hub.ctx, server, hub.folder, revision.signal,
    server.type === "http" ? authorization(hub.store, server) : undefined)
    .then(async (conn) => {
      try {
        await reconcile(hub.store, server, conn.tools);
        await serverError(hub.store, server, undefined);
        return conn;
      } catch (error) {
        await conn.close();
        throw error;
      }
    })
    .catch(async (error: unknown) => {
      if (!revision.signal.aborted) await serverError(hub.store, server, problem(error, problems.list));
      if (hub.clients.get(server.name) === opening) hub.clients.delete(server.name);
      throw error;
    });
  hub.clients.set(server.name, opening);
  return opening;
}

async function currentServers(ctx: CallerActionContext, hub: Hub) {
  const [names, current, overrides] = await Promise.all([
    ctx.functions.list().then(reservedNames),
    hub.store.list(),
    ctx.call.threadId ? ctx.runQuery(internal.settings.ownThreadOverrides, { threadId: ctx.call.threadId }) : Promise.resolve([]),
  ]);
  const disabledServers = disabledNames(overrides, "server");
  return hub.snapshot.flatMap((before) => {
    const now = current.find((server) => server.name === before.name && server.revision === before.revision);
    return now && !disabledServers.has(now.name) && !hub.revisions.get(now.name)?.signal.aborted && !reserved(now.name, names) ? [{ before, now }] : [];
  });
}

function allowed(before: Registration, now: Registration, tool: McpTool) {
  const hash = toolFingerprint(tool);
  if (now.off || now.denied?.includes(tool.name)) return false;
  return Object.hasOwn(before.grants ?? {}, tool.name) && before.grants?.[tool.name] === hash &&
    Object.hasOwn(now.grants ?? {}, tool.name) && now.grants?.[tool.name] === hash;
}

async function sourceTools(ctx: CallerActionContext, hub: Hub) {
  if (!hub.rules.size) return [];
  const [rules, overrides] = await Promise.all([
    sourceRules(ctx),
    ctx.call.threadId ? ctx.runQuery(internal.settings.ownThreadOverrides, { threadId: ctx.call.threadId }) : Promise.resolve([]),
  ]);
  const disabledPlugins = disabledNames(overrides, "plugin");
  if (!hub.contributions) hub.contributions = providers(hub.ctx).then(sourceCatalog);
  return (await hub.contributions).filter(({ rule, plugin }) => hub.rules.has(rule) && rules.has(rule) && !disabledPlugins.has(plugin));
}

export const listTools = internalAction({
  on: "caller",
  args: { id: v.string() },
  async handler(ctx, { id }): Promise<McpTool[]> {
    const hub = ownHub(ctx, id);
    if (!hub?.active) return [];
    const [servers, sources] = await Promise.all([currentServers(ctx, hub), sourceTools(ctx, hub)]);
    const groups = await Promise.all(servers.map(async ({ before, now }) => {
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
    const deadline = Date.now() + callMs;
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
        return await hub.queue.run(source.plugin, deadline, [ctx.signal, hub.controller.signal], async () => ({
          ok: true, value: safeReply(
            await source.implementation.callTool({ name: source.tool.name, args: bound }), []),
        }));
      } catch {
        return { ok: false, error: "failed" };
      }
    }
    if (candidates.length !== 1 || sources.length) return { ok: false, error: "disabled" };
    const { before, now, tool } = candidates[0]!;
    const revision = hub.revisions.get(now.name)!;
    try {
      const signals = [ctx.signal, revision.signal];
      return await hub.queue.run(now.name, deadline, signals, async () => {
        const conn = await awaitCall(connect(hub, now), deadline, signals);
        const found = conn.tools.find(({ name }) => name === tool);
        const latest = (await awaitCall(hub.store.list(), deadline, signals))
          .find((server) => server.name === now.name && server.revision === now.revision);
        if (!found || !latest || revision.signal.aborted || !allowed(before, latest, found)) return { ok: false, error: "disabled" };
        return { ok: true, upstream: true, value: await conn.call(found, args as JsonObject, ctx.signal, privateValues(latest), deadline) };
      });
    } catch (error) {
      const reason = problem(error, problems.call);
      if (!revision.signal.aborted && !ctx.signal.aborted) await serverError(hub.store, now, reason);
      return { ok: false, error: "failed", reason };
    }
  },
});
