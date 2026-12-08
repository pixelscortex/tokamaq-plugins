/// <reference types="node" />
import { lstat, mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join } from "node:path";
import { v, type CallerActionContext } from "@tokamaq/sdk";
import type { McpServer } from "plugin:ai/contracts";
import { action } from "./functions";
import { tokenHash } from "./token";

type Registration = McpServer & { lastCall?: boolean };

const namePattern = /^[a-z][a-z0-9_-]{0,23}$/;
const variablePattern = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
const secretLimit = 4096;
const storeLimit = 96 * 1024;
const serverLimit = 16;

const secret = v.object({ key: v.string(), value: v.string() });
const serverInput = v.union(
  v.object({ type: v.literal("http"), url: v.string(), bearer: v.optional(v.string()) }),
  v.object({ type: v.literal("stdio"), command: v.string(), args: v.array(v.string()), env: v.optional(v.array(secret)) }),
);

function pathFor(ctx: CallerActionContext) {
  const root = process.env.TOKAMAQ_APP_DATA_DIR;
  if (!root || !isAbsolute(root)) throw new Error("This device has no private storage for MCP servers.");
  return join(root, "mcp", tokenHash(JSON.stringify([ctx.auth.user.id, ctx.auth.device.id])) + ".json");
}

async function read(path: string): Promise<Registration[]> {
  const stat = await lstat(path).catch((cause: NodeJS.ErrnoException) => {
    if (cause.code === "ENOENT") return null;
    throw cause;
  });
  if (!stat) return [];
  if (!stat.isFile() || stat.size > storeLimit) throw new Error("Invalid MCP registration store.");
  return JSON.parse(await readFile(path, "utf8")) as Registration[];
}

async function save(path: string, servers: Registration[]) {
  const value = JSON.stringify(servers);
  if (new TextEncoder().encode(value).length > storeLimit)
    throw new Error("The MCP registration store is full.");
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const temp = path + "." + crypto.randomUUID();
  await writeFile(temp, value, { mode: 0o600, flag: "wx" });
  try {
    await rename(temp, path);
  } finally {
    await unlink(temp).catch(() => {});
  }
}

const writes = new Map<string, Promise<unknown>>();

function update(ctx: CallerActionContext, edit: (servers: Registration[]) => Registration[]) {
  const path = pathFor(ctx);
  const next = (writes.get(path) ?? Promise.resolve()).catch(() => {}).then(async () => {
    const servers = await read(path).catch(() => { throw new Error("Could not read the MCP registrations on this device."); });
    const updated = edit(servers);
    try {
      await save(path, updated);
    } catch {
      throw new Error("Could not save the MCP registrations on this device.");
    }
  });
  writes.set(path, next);
  return next.finally(() => {
    if (writes.get(path) === next) writes.delete(path);
  });
}

export function registeredServers(ctx: CallerActionContext) {
  return read(pathFor(ctx)).then((servers) => servers.map(({ lastCall: _lastCall, ...server }) => server));
}

export async function saveOutcomes(ctx: CallerActionContext, calls: readonly { server: string; ok: boolean }[]) {
  if (!calls.length) return;
  const outcomes = new Map(calls.map(({ server, ok }) => [server, ok]));
  await update(ctx, (servers) => servers.map((server) =>
    outcomes.has(server.name) ? { ...server, lastCall: outcomes.get(server.name)! } : server));
}

function visible(server: Registration) {
  const state = server.lastCall === undefined ? "configured" as const : server.lastCall ? "used" as const : "failed" as const;
  const status = { state, ...(state === "failed" && { lastError: "The last tool call failed." }) };
  return server.type === "http"
    ? { name: server.name, type: server.type, url: server.url, hasSecrets: Boolean(server.bearer), ...status }
    : { name: server.name, type: server.type, command: server.command, args: server.args,
        hasSecrets: Object.keys(server.env).length > 0, ...status };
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
  if (value.length > secretLimit || /[\u0000-\u001f\u007f]/.test(value))
    throw new Error("Secrets must be single-line values of at most 4096 characters.");
  return value;
}

function checkName(name: string) {
  if (!namePattern.test(name) || name === "tokamaq")
    throw new Error("Use a server name starting with a lowercase letter, up to 24 letters, numbers, dashes or underscores.");
}

export const list = action({
  on: "caller",
  handler: async (ctx) => {
    try {
      return (await read(pathFor(ctx))).map(visible);
    } catch {
      throw new Error("Could not read the MCP registrations on this device.");
    }
  },
});

export const set = action({
  on: "caller",
  args: { name: v.string(), server: serverInput },
  handler: async (ctx, { name, server }) => {
    checkName(name);
    await update(ctx, (servers) => {
      const index = servers.findIndex((entry) => entry.name === name);
      const old = servers[index];
      if (!old && servers.length >= serverLimit) throw new Error("This device has too many registered MCP servers.");
      let updated: McpServer;
      if (server.type === "http") {
        const url = checkedUrl(server.url);
        const bearer = server.bearer === undefined
          ? (old?.type === "http" && old.url === url ? old.bearer : undefined)
          : checkedSecret(server.bearer);
        updated = { name, type: server.type, url, ...(bearer && { bearer }) };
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
        updated = { name, type: server.type, command, args: server.args, env };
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
    await update(ctx, (servers) => servers.filter((entry) => entry.name !== name));
  },
});
