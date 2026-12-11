/// <reference types="node" />
import { v, type CallerActionContext } from "@tokamaq/sdk";
import { internal } from "./_generated/internal";
import { action } from "./functions";
import { recoverClosed } from "./recovery";
import { newToken } from "./token";
import { registrations, type Registration } from "./registration-store";
import { editServer, inspectServer, reserved, reservedNames } from "./registered-tools";
import { destination } from "../destinations";
import { disconnectClients } from "./hub";
import { toolDescription, toolFingerprint } from "./tool-definition";

const namePattern = /^[a-z][a-z0-9_-]{0,23}$/;
const variablePattern = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
const secretLimit = 4096;
const serverLimit = 16;

const secret = v.object({ key: v.string(), value: v.string() });
const serverInput = v.union(
  v.object({ type: v.literal("http"), url: v.string(), bearer: v.optional(v.string()),
    auth: v.optional(v.union(v.literal("none"), v.literal("bearer"), v.literal("oauth"))),
    clientId: v.optional(v.string()) }),
  v.object({ type: v.literal("stdio"), command: v.string(), args: v.array(v.string()), env: v.optional(v.array(secret)) }),
);

type Connection = "connected" | "connecting" | "not-connected" | "needs-attention" | "ready";

function counts(server: Registration) {
  const denied = new Set(server.denied);
  const known = new Set([...Object.keys(server.grants ?? {}), ...denied]);
  const on = server.off ? 0 : Object.keys(server.grants ?? {}).filter((name) => !denied.has(name)).length;
  const changed = (server.changed ?? []).filter((name) => !denied.has(name)).length;
  return { on, total: known.size, changed };
}

function visible(server: Registration) {
  const info = { lastError: server.lastError ?? null, off: Boolean(server.off), tools: counts(server) };
  const connection: Connection = server.type === "http" && server.auth === "oauth"
    ? server.lastError ? "needs-attention" : server.oauth?.pending && server.oauth.pending.expiresAt > Date.now()
      ? "connecting" : server.oauth?.tokens ? "connected" : "not-connected"
    : "ready";
  return server.type === "http"
    ? { ...info, name: server.name, type: server.type, url: server.url, auth: server.auth, connection: connection as Connection,
        hasClientId: Boolean(server.oauth?.clientId), hasSecrets: Boolean(server.bearer) }
    : { ...info, name: server.name, type: server.type, command: server.command, args: server.args,
        hasSecrets: Object.keys(server.env).length > 0 };
}

function checkedUrl(input: string) {
  try {
    const url = destination(input);
    if (url.search || url.href.length > 2048) throw new Error();
    return url.href;
  } catch {
    throw new Error("Enter an HTTPS URL or a loopback HTTP URL without credentials, a query string, or a fragment.");
  }
}

function checkedSecret(value: string) {
  if (value.length > secretLimit || value.includes("${") || /[\u0000-\u001f\u007f]/.test(value))
    throw new Error("Secrets must be single-line literal values of at most 4096 characters.");
  return value;
}

function checkName(name: string) {
  if (!namePattern.test(name) || name.includes("__") || name === "tokamaq")
    throw new Error("Use a server name starting with a lowercase letter, up to 24 letters, numbers, dashes or underscores.");
}

export const list = action({
  on: "caller",
  description: "List external MCP servers registered in Tokamaq on this device.",
  args: {},
  handler: async (ctx) => {
    await recoverClosed(ctx, internal.sessions);
    return (await registrations(ctx).list()).map(visible);
  },
});

export const set = action({
  on: "caller",
  description: "Register or update an external HTTP or stdio MCP server in Tokamaq on this device.",
  args: { name: v.string(), server: serverInput },
  handler: async (ctx, { name, server }) => {
    await recoverClosed(ctx, internal.sessions);
    checkName(name);
    if (reserved(name, reservedNames(await ctx.functions.list())))
      throw new Error("That server name is reserved for an installed plugin.");
    const store = registrations(ctx);
    let revision: string | undefined;
    await store.update((servers) => {
      const index = servers.findIndex((entry) => entry.name === name);
      const old = servers[index];
      revision = old?.revision;
      if (!old && servers.length >= serverLimit) throw new Error("This device has too many registered MCP servers.");
      const base = {
        name, scope: "personal" as const, revision: newToken(),
        ...(old?.denied?.length && { denied: old.denied }), ...(old?.off && { off: true }),
      };
      let updated: Registration;
      if (server.type === "http") {
        const url = checkedUrl(server.url);
        const previous = old?.type === "http" && old.url === url ? old : undefined;
        const auth = server.auth ?? (server.bearer !== undefined
          ? (server.bearer ? "bearer" : "none") : previous?.auth ?? "none");
        const bearer = auth === "bearer" ? checkedSecret(server.bearer ?? previous?.bearer ?? "") : undefined;
        if (auth === "bearer" && !bearer) throw new Error("Enter a bearer secret.");
        const clientId = server.clientId === undefined ? previous?.oauth?.clientId : checkedSecret(server.clientId);
        const oauth = auth === "oauth"
          ? (previous?.auth === "oauth" && previous.oauth?.clientId === clientId
            ? previous.oauth
            : { ...(clientId && { clientId }) })
          : undefined;
        updated = { ...base, type: server.type, url, auth, ...(bearer && { bearer }), ...(oauth && { oauth }) };
      } else {
        const command = server.command.trim();
        if (!command || command.length > 1024 || /[\u0000-\u001f\u007f]/.test(command) || server.args.length > 32 ||
            server.args.some((arg) => arg.length > 2048 || arg.includes("\0")))
          throw new Error("Enter a command and at most 32 arguments.");
        const sameCommand = old?.type === "stdio" && old.command === command &&
          JSON.stringify(old.args) === JSON.stringify(server.args);
        const entries = server.env ?? [];
        if (entries.length > 16 || entries.some(({ key }) => !variablePattern.test(key) || key.startsWith("TOKAMAQ_MCP_")) ||
            new Set(entries.map(({ key }) => key)).size !== entries.length)
          throw new Error("Enter up to 16 different environment variable names.");
        const env = server.env === undefined && sameCommand ? old.env
          : Object.fromEntries(entries.map(({ key, value }) => [key, checkedSecret(value)]));
        updated = { ...base, type: server.type, command, args: server.args, env };
      }
      if (index >= 0) return servers.map((entry, i) => i === index ? updated : entry);
      return [...servers, updated];
    });
    if (revision) disconnectClients(store, name, revision);
    await discover(ctx, name);
  },
});

// Lists a server's tools right after it is registered or switched on, so they reach agents
// from the next turn. A server that is signed out or unreachable is listed later.
async function discover(ctx: CallerActionContext, name: string) {
  const server = (await registrations(ctx).list()).find((row) => row.name === name);
  if (!server || server.off || server.type === "http" && server.auth === "oauth" && !server.oauth?.tokens) return;
  await inspectServer(ctx, name, async () => {}).catch(() => {});
}

export const remove = action({
  on: "caller",
  description: "Remove a registered external MCP server from Tokamaq on this device.",
  args: { name: v.string() },
  handler: async (ctx, { name }) => {
    checkName(name);
    const store = registrations(ctx);
    let revision: string | undefined;
    await store.update((servers) => servers.filter((entry) => {
      if (entry.name !== name) return true;
      revision = entry.revision;
      return false;
    }));
    if (revision) disconnectClients(store, name, revision);
  },
});

export const tools = action({
  on: "caller",
  description: "Connect to a registered MCP server and list its tools with fingerprints and enabled status.",
  args: { name: v.string() },
  async handler(ctx, { name }) {
    const store = registrations(ctx);
    const tools: {
      name: string; description?: string; inputSchema: string; fingerprint: string; enabled: boolean; changed: boolean;
    }[] = [];
    await inspectServer(ctx, name, async (conn, server) => {
      const current = (await store.list()).find((row) => row.name === name && row.revision === server.revision);
      if (!current) return;
      for (const tool of conn.tools) {
        const fingerprint = toolFingerprint(tool);
        tools.push({
          name: tool.name,
          ...(tool.description !== undefined && { description: toolDescription(tool.description) }),
          inputSchema: JSON.stringify(tool.inputSchema),
          fingerprint,
          enabled: !current.off && !current.denied?.includes(tool.name) && current.grants?.[tool.name] === fingerprint,
          changed: current.changed?.includes(tool.name) ?? false,
        });
      }
    });
    return tools;
  },
});

async function switchServer(ctx: CallerActionContext, name: string, enabled: boolean) {
  const store = registrations(ctx);
  const server = (await store.list()).find((row) => row.name === name);
  if (!server) throw new Error("That server is unavailable.");
  await editServer(store, server, (row) => enabled
    ? { ...row, off: false, denied: [] }
    : { ...row, off: true });
  if (enabled) await discover(ctx, name);
}

export const setServer = action({
  on: "caller",
  description: "Turn every tool on a registered MCP server on or off at once.",
  args: { name: v.string(), enabled: v.boolean() },
  handler: (ctx, { name, enabled }) => switchServer(ctx, name, enabled),
});

const reviewedTool = v.object({ name: v.string(), fingerprint: v.string() });

export const setTool = action({
  on: "caller",
  description: "Turn tools on a registered MCP server on or off. Tools start on. Leave out tool to switch the whole server. " +
    "Turning a tool on also marks a changed definition as reviewed; pass reviewed [{ name, fingerprint }] from mcp__servers__tools to require the definition you saw.",
  args: {
    name: v.string(), tool: v.optional(v.string()), enabled: v.boolean(),
    reviewed: v.optional(v.array(reviewedTool)),
  },
  async handler(ctx, { name, tool, enabled, reviewed }) {
    if (tool === undefined && !reviewed) {
      await switchServer(ctx, name, enabled);
      return { changed: [] as string[] };
    }
    const store = registrations(ctx);
    if (!enabled) {
      const server = (await store.list()).find((row) => row.name === name);
      if (!server) throw new Error("That server is unavailable.");
      if (tool === undefined) await switchServer(ctx, name, false);
      else await editServer(store, server, (row) => {
        const grants = { ...row.grants };
        delete grants[tool];
        return {
          ...row, grants, denied: [...new Set([...(row.denied ?? []), tool])],
          changed: (row.changed ?? []).filter((name) => name !== tool),
        };
      });
      return { changed: [] as string[] };
    }
    if (reviewed && (!reviewed.length || reviewed.length > 200 ||
        new Set(reviewed.map(({ name }) => name)).size !== reviewed.length ||
        reviewed.some(({ name, fingerprint }) => !/^[\w-]{1,64}$/.test(name) || !/^[0-9a-f]{64}$/.test(fingerprint)) ||
        (tool !== undefined && (reviewed.length !== 1 || reviewed[0]?.name !== tool))))
      throw new Error("Review the current tool definitions before turning them on.");
    if (tool !== undefined && !/^[\w-]{1,64}$/.test(tool)) throw new Error("That tool is unavailable.");
    if (reserved(name, reservedNames(await ctx.functions.list()))) throw new Error("That server name is reserved.");
    const wanted = reviewed ?? [{ name: tool!, fingerprint: undefined }];
    const changed: string[] = [];
    await inspectServer(ctx, name, async (conn, server) => {
      const current = new Map(conn.tools.map((tool) => [tool.name, toolFingerprint(tool)]));
      const saved = await editServer(store, server, (row) => {
        const grants = new Map(Object.entries(row.grants ?? {}));
        const stale = new Set(row.changed);
        const denied = new Set(row.denied);
        for (const { name, fingerprint } of wanted) {
          const now = current.get(name);
          if (now !== undefined && (fingerprint === undefined || now === fingerprint)) {
            grants.set(name, now);
            stale.delete(name);
            denied.delete(name);
          } else {
            changed.push(name);
          }
        }
        return { ...row, off: false, grants: Object.fromEntries(grants), changed: [...stale], denied: [...denied] };
      });
      if (!saved) changed.push(...wanted.map(({ name }) => name));
    });
    return { changed };
  },
});
