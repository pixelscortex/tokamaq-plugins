import { excludedPlugin } from "./excluded-functions";
import type { CallerActionContext } from "@tokamaq/sdk";
import { registrations, type Registration, type RegistrationStore } from "./registration-store";
import { authorization } from "./oauth-client";
import type { McpTool } from "./protocol";
import { toolFingerprint } from "./tool-definition";
import { openUpstream, problem, problems, toolName, type Upstream } from "./upstream";

export function reservedNames(entries: Awaited<ReturnType<CallerActionContext["functions"]["list"]>>) {
  return new Set(["tokamaq", "ai", ...entries.map(({ name }) => name.split("/")[0])]);
}

export function reserved(name: string, names: ReadonlySet<string | undefined>) {
  return names.has(name) || excludedPlugin(name) || name === "mcp";
}

export async function editServer<T extends Registration = Registration>(
  store: RegistrationStore,
  server: T,
  edit: (current: T) => T | null,
) {
  let saved = false;
  await store.update((rows) => rows.map((row) => {
    if (row.type !== server.type || row.name !== server.name || row.revision !== server.revision) return row;
    const updated = edit(row as T);
    if (!updated) return row;
    saved = true;
    return updated;
  }));
  return saved;
}

export async function serverError(store: RegistrationStore, server: Registration, lastError: string | undefined) {
  await editServer(store, server, (row) => row.lastError === lastError ? row : { ...row, lastError }).catch(() => {});
}

// Brings the stored tool list in line with what the server lists now: new tools start on,
// a tool whose definition changed stays on under its new fingerprint and is flagged, and
// tools the server stopped listing are forgotten. Turned-off tools and switched-off
// servers are left as they are.
export function reconciled<T extends Registration>(row: T, tools: readonly McpTool[]): T | null {
  if (row.off) return null;
  const versions = new Map(tools.map((tool) => [tool.name, toolFingerprint(tool)]));
  const denied = new Set(row.denied);
  const grants: Record<string, string> = {};
  const changed = new Set((row.changed ?? []).filter((name) => versions.has(name) && !denied.has(name)));
  for (const [name, hash] of versions) {
    if (denied.has(name)) continue;
    const before = row.grants?.[name];
    if (before !== undefined && before !== hash) changed.add(name);
    grants[name] = hash;
  }
  const same = Object.keys(grants).length === Object.keys(row.grants ?? {}).length &&
    Object.entries(grants).every(([name, hash]) => row.grants?.[name] === hash) &&
    changed.size === (row.changed?.length ?? 0) && [...changed].every((name) => row.changed?.includes(name));
  return same ? null : { ...row, grants, changed: [...changed] };
}

/** Clears the changed mark from one tool, or from every tool of the server. Nothing is turned on or off. */
export function acknowledged<T extends Registration>(row: T, tool?: string): T | null {
  const changed = tool === undefined ? [] : (row.changed ?? []).filter((name) => name !== tool);
  return changed.length === (row.changed?.length ?? 0) ? null : { ...row, changed };
}

export async function reconcile(store: RegistrationStore, server: Registration, tools: readonly McpTool[]) {
  if (!reconciled(server, tools)) return;
  await editServer(store, server, (row) => reconciled(row, tools));
}

function signedOut(server: Registration) {
  return server.type === "http" && server.auth === "oauth" && !server.oauth?.tokens;
}

// Servers whose tools can reach agents this turn: every server that is switched on and,
// for OAuth, signed in. A server never listed yet is connected during the turn so its
// tools are known from the next turn on.
export async function approved(ctx: CallerActionContext) {
  const store = registrations(ctx);
  const excluded = reservedNames(await ctx.functions.list());
  return (await store.list()).filter((server) => !reserved(server.name, excluded) && !server.off && !signedOut(server));
}

export function approvedNames(servers: readonly Registration[]) {
  return servers.flatMap((server) => server.off ? [] : Object.keys(server.grants ?? {}).flatMap((name) => {
    if (server.denied?.includes(name)) return [];
    const qualified = toolName(server.name, name);
    return qualified ? [qualified] : [];
  }));
}

export async function inspectServer(ctx: CallerActionContext, name: string, use: (upstream: Upstream, server: Registration) => Promise<void>) {
  const store = registrations(ctx);
  const server = (await store.list()).find((row) => row.name === name);
  if (!server) throw new Error("That server is unavailable.");
  await ctx.withPrograms(async (stop, scoped) => {
    try {
      const conn = await openUpstream(scoped, server, undefined, scoped.signal,
        server.type === "http" ? authorization(store, server) : undefined);
      try {
        await reconcile(store, server, conn.tools);
        await use(conn, server);
        await serverError(store, server, undefined);
      } finally {
        await conn.close();
      }
    } catch (error) {
      const reason = problem(error, problems.list);
      await serverError(store, server, reason);
      throw new Error(reason);
    } finally {
      await stop().catch(() => {});
    }
  });
}
