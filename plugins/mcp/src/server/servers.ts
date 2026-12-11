/// <reference types="node" />
import { v } from "@tokamaq/sdk";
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

function visible(server: Registration) {
  const info = { lastError: server.lastError ?? null };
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
      const base = { name, scope: "personal" as const, revision: newToken() };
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
  },
});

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
          enabled: current.grants?.[tool.name] === fingerprint,
          changed: current.changed?.includes(tool.name) ?? false,
        });
      }
    });
    return tools;
  },
});

const reviewedTool = v.object({ name: v.string(), fingerprint: v.string() });

export const setTool = action({
  on: "caller",
  description: "Enable or disable tools on a registered MCP server (pass reviewed [{ name, fingerprint }] from mcp__servers__tools when enabling).",
  args: {
    name: v.string(), tool: v.optional(v.string()), enabled: v.boolean(),
    reviewed: v.optional(v.array(reviewedTool)),
  },
  async handler(ctx, { name, tool, enabled, reviewed }) {
    const store = registrations(ctx);
    if (!enabled) {
      const server = (await store.list()).find((row) => row.name === name);
      if (server) await editServer(store, server, (row) => {
        const grants = { ...row.grants };
        if (tool !== undefined) delete grants[tool];
        return { ...row, grants: tool === undefined ? {} : grants };
      });
      return { changed: [] as string[] };
    }
    if (!reviewed?.length || reviewed.length > 200 ||
        new Set(reviewed.map(({ name }) => name)).size !== reviewed.length ||
        reviewed.some(({ name, fingerprint }) => !/^[\w-]{1,64}$/.test(name) || !/^[0-9a-f]{64}$/.test(fingerprint)) ||
        (tool !== undefined && (reviewed.length !== 1 || reviewed[0]?.name !== tool)))
      throw new Error("Review the current tool definitions before turning them on.");
    if (reserved(name, reservedNames(await ctx.functions.list()))) throw new Error("That server name is reserved.");
    const changed: string[] = [];
    await inspectServer(ctx, name, async (conn, server) => {
      const current = new Map(conn.tools.map((tool) => [tool.name, toolFingerprint(tool)]));
      const saved = await editServer(store, server, (row) => {
        const grants = new Map(Object.entries(row.grants ?? {}));
        const stale = new Set(row.changed);
        for (const { name, fingerprint } of reviewed) {
          if (current.get(name) === fingerprint) {
            grants.set(name, fingerprint);
            stale.delete(name);
          } else {
            if (grants.get(name) === fingerprint) grants.delete(name);
            stale.add(name);
            changed.push(name);
          }
        }
        return { ...row, grants: Object.fromEntries(grants), changed: [...stale] };
      });
      if (!saved) changed.push(...reviewed.map(({ name }) => name));
    });
    return { changed };
  },
});
