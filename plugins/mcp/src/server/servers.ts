/// <reference types="node" />
import { v } from "@tokamaq/sdk";
import { internal } from "./_generated/internal";
import { action } from "./functions";
import { recoverClosed } from "./recovery";
import { newToken } from "./token";
import { registrations, type Registration } from "./registration-store";
import { editServer, inspectServer, reserved, reservedNames } from "./registered-tools";
import { schemaHash } from "./upstream";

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
    const url = new URL(input);
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.hash ||
        url.search || url.href.length > 2048) throw new Error();
    return url.href;
  } catch {
    throw new Error("Enter an HTTP or HTTPS URL without credentials, a query string, or a fragment.");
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
  handler: async (ctx) => {
    await recoverClosed(ctx, internal.sessions);
    try {
      return (await registrations(ctx).list()).map(visible);
    } catch {
      throw new Error("Could not read the MCP registrations on this device.");
    }
  },
});

export const set = action({
  on: "caller",
  args: { name: v.string(), server: serverInput },
  handler: async (ctx, { name, server }) => {
    await recoverClosed(ctx, internal.sessions);
    checkName(name);
    if (reserved(name, reservedNames(await ctx.functions.list())))
      throw new Error("That server name is reserved for an installed plugin.");
    await registrations(ctx).update((servers) => {
      const index = servers.findIndex((entry) => entry.name === name);
      const old = servers[index];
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
  },
});

export const remove = action({
  on: "caller",
  args: { name: v.string() },
  handler: async (ctx, { name }) => {
    checkName(name);
    await registrations(ctx).update((servers) => servers.filter((entry) => entry.name !== name));
  },
});

export const tools = action({
  on: "caller",
  args: { name: v.string() },
  async handler(ctx, { name }) {
    let names: { name: string; enabled: boolean; changed: boolean }[] = [];
    await inspectServer(ctx, name, async (conn) => {
      const current = (await registrations(ctx).list()).find((row) => row.name === name);
      names = conn.tools.map(({ name, inputSchema }) => ({
        name,
        enabled: current?.grants?.[name] === schemaHash(inputSchema),
        changed: current?.changed?.includes(name) ?? false,
      }));
    });
    return names;
  },
});

export const setTool = action({
  on: "caller",
  args: { name: v.string(), tool: v.optional(v.string()), enabled: v.boolean() },
  async handler(ctx, { name, tool, enabled }) {
    const store = registrations(ctx);
    const set = (server: Registration, entries: [string, string][]) => editServer(store, server, (row) => {
      const grants = new Map(Object.entries(row.grants ?? {}));
      const changed = new Set(row.changed);
      if (enabled) {
        for (const [name, hash] of entries) {
          grants.set(name, hash);
          changed.delete(name);
        }
      } else if (tool !== undefined) {
        grants.delete(tool);
      } else {
        grants.clear();
      }
      return { ...row, grants: Object.fromEntries(grants), changed: [...changed] };
    });
    if (!enabled) {
      const server = (await store.list()).find((row) => row.name === name);
      if (server) await set(server, []);
      return;
    }
    if (reserved(name, reservedNames(await ctx.functions.list()))) throw new Error("That server name is reserved.");
    await inspectServer(ctx, name, async (conn, server) => {
      const choices = conn.tools.filter(({ name }) => tool === undefined || name === tool);
      if (tool !== undefined && !choices.length) throw new Error("That tool is unavailable.");
      await set(server, choices.map(({ name, inputSchema }) => [name, schemaHash(inputSchema)]));
    });
  },
});
