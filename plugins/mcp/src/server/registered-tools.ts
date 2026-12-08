import { excludedFunction } from "./excluded-functions";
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
  return names.has(name) || excludedFunction(name, "", "");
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

export async function reconcile(store: RegistrationStore, server: Registration, tools: readonly McpTool[]) {
  const versions = new Map(tools.map((tool) => [tool.name, toolFingerprint(tool)]));
  const different = Object.entries(server.grants ?? {}).filter(([name, hash]) => versions.get(name) !== hash);
  if (!different.length) return;
  await editServer(store, server, (row) => {
    const grants = { ...row.grants };
    const changed = new Set(row.changed);
    for (const [name, hash] of different) {
      if (grants[name] !== hash) continue;
      delete grants[name];
      changed.add(name);
    }
    return { ...row, grants, changed: [...changed] };
  });
}

export async function approved(ctx: CallerActionContext) {
  const store = registrations(ctx);
  const excluded = reservedNames(await ctx.functions.list());
  return (await store.list()).filter(({ name, grants }) => !reserved(name, excluded) && grants && Object.keys(grants).length);
}

export function approvedNames(servers: readonly Registration[]) {
  return servers.flatMap((server) => Object.keys(server.grants ?? {}).flatMap((name) => {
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
