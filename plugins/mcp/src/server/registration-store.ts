/// <reference types="node" />
import { lstat, mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join } from "node:path";
import type { AuthContext, LocalProcess } from "@tokamaq/sdk";
import type { StoredOAuthClientInformation, OAuthDiscoveryState, StoredOAuthTokens } from "../../portable-client.js";
import { privateWindowsFolder } from "./registration-acl";
import { tokenHash } from "./token";

export type OAuth = {
  clientId?: string;
  redirect?: string;
  client?: StoredOAuthClientInformation;
  discovery?: OAuthDiscoveryState;
  tokens?: StoredOAuthTokens;
  expiresAt?: number;
  pending?: { hash: string; state: string; verifier: string; expiresAt: number };
};

type Base = {
  name: string;
  scope: "personal";
  revision: string;
  // Tools start on. grants holds the fingerprint each listed tool had when it was last
  // seen and allowed; a tool whose definition moved on keeps working under its new
  // fingerprint and is listed in changed until the person reviews it.
  grants?: Record<string, string>;
  changed?: readonly string[];
  // Tools the person turned off, by upstream name.
  denied?: readonly string[];
  // The whole server is switched off; no tool reaches agents.
  off?: boolean;
  lastError?: string;
};

export type Registration = Base & (
  | { type: "http"; url: string; auth: "none" | "bearer" | "oauth"; bearer?: string; oauth?: OAuth }
  | { type: "stdio"; command: string; args: readonly string[]; env: Readonly<Record<string, string>> }
);

export interface RegistrationStore {
  readonly key: string;
  list(): Promise<Registration[]>;
  update(edit: (servers: Registration[]) => Registration[]): Promise<void>;
}

const storeLimit = 1024 * 1024;
// Read when called: the app inspects this bundle where `process` does not exist.
const onWindows = () => process.platform === "win32";

function pathFor(ctx: { auth: AuthContext }) {
  const root = process.env.TOKAMAQ_APP_DATA_DIR;
  if (!root || !isAbsolute(root)) throw new Error("This device has no private storage for MCP servers.");
  return join(root, "mcp", tokenHash(JSON.stringify([ctx.auth.user.id, ctx.auth.device.id])) + ".json");
}

async function read(path: string, proc: LocalProcess): Promise<Registration[]> {
  if (onWindows() && !await privateWindowsFolder(proc, dirname(path))) return [];
  const stat = await lstat(path).catch((cause: NodeJS.ErrnoException) => {
    if (cause.code === "ENOENT") return null;
    throw cause;
  });
  if (!stat) return [];
  if (!stat.isFile() || stat.size > storeLimit) throw new Error("Invalid MCP registration store.");
  if (!onWindows() && (stat.mode & 0o077) !== 0) throw new Error("Invalid MCP registration permissions.");
  const entries = JSON.parse(await readFile(path, "utf8")) as Registration[];
  if (!Array.isArray(entries)) throw new Error("Invalid MCP registration store.");
  return entries.map((entry) => ({
    ...entry,
    scope: "personal",
    revision: entry.revision ?? tokenHash(JSON.stringify(entry)),
    ...(entry.type === "http" && { auth: entry.auth ?? (entry.bearer ? "bearer" : "none") }),
  }));
}

async function save(path: string, proc: LocalProcess, servers: Registration[]) {
  const value = JSON.stringify(servers);
  if (new TextEncoder().encode(value).length > storeLimit)
    throw new Error("The MCP registration store is full.");
  if (onWindows()) await privateWindowsFolder(proc, dirname(path), true);
  else await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const temp = path + "." + crypto.randomUUID();
  await writeFile(temp, value, { mode: 0o600, flag: "wx" });
  try {
    await rename(temp, path);
  } finally {
    await unlink(temp).catch(() => {});
  }
}

const writes = new Map<string, Promise<unknown>>();

function update(path: string, proc: LocalProcess, edit: (servers: Registration[]) => Registration[]) {
  const next = (writes.get(path) ?? Promise.resolve()).catch(() => {}).then(async () => {
    const servers = await read(path, proc).catch(() => { throw new Error("Could not read the MCP registrations on this device."); });
    const updated = edit(servers);
    if (updated.length === servers.length && updated.every((server, index) => server === servers[index])) return;
    try {
      await save(path, proc, updated);
    } catch {
      throw new Error("Could not save the MCP registrations on this device.");
    }
  });
  writes.set(path, next);
  return next.finally(() => {
    if (writes.get(path) === next) writes.delete(path);
  });
}

export function registrations(ctx: { auth: AuthContext; proc: LocalProcess }): RegistrationStore {
  const path = pathFor(ctx);
  return {
    key: path,
    list: () => read(path, ctx.proc).catch(() => { throw new Error("Could not read the MCP registrations on this device."); }),
    update: (edit) => update(path, ctx.proc, edit),
  };
}
