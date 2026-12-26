import { createEffect, createMemo, createSignal } from "solid-js";
import { useClient, useQuery } from "@tokamaq/sdk/client";
import { isFailure, type ArgsOf } from "@tokamaq/sdk";
import { destination } from "../destinations";
import { api } from "../server/_generated/api";
import { signedOut, type Attempt, type HttpServer, type Selection, type Server, type ServerTool, type SourceTool, type Tool } from "./shared";

export type PluginGroup = { plugin: string; functions: Tool[]; sources: SourceTool[]; on: number; total: number };

/** The MCP settings state and every change it can save, shared by the sources column and the detail pane. */
export function createController() {
  const client = useClient();
  const mcpState = useQuery(client, api.settings.state, () => ({}));
  const tools = useQuery(client, api.settings.tools, () => ({}));
  const recent = useQuery(client, api.activity.recent, () => ({}));
  const [servers, setServers] = createSignal<Server[]>();
  const [sourceTools, setSourceTools] = createSignal<SourceTool[]>([]);
  const [serverTools, setServerTools] = createSignal<Record<string, ServerTool[]>>({});
  const [loadingTools, setLoadingTools] = createSignal<string>();
  const [error, setError] = createSignal<string>();
  const [busy, setBusy] = createSignal(false);
  const [selection, setSelection] = createSignal<Selection>({ kind: "overview" });
  const [search, setSearch] = createSignal("");
  const [attempt, setAttempt] = createSignal<Attempt>();
  const [pasted, setPasted] = createSignal("");
  const returned = useQuery(client, api["oauth-pending"].status, () => ({ hash: attempt()?.hash ?? "" }));

  async function refresh() {
    const listed = await client.action(api.servers.list, {});
    if (isFailure(listed)) throw new Error("Could not read registrations.");
    setServers(listed);
  }

  async function loadSources() {
    const listed = await client.action(api.sources.list, {});
    if (!isFailure(listed)) setSourceTools(listed);
  }

  async function loadTools(name: string) {
    setLoadingTools(name);
    try {
      const listed = await client.action(api.servers.tools, { name });
      if (isFailure(listed)) throw new Error();
      setServerTools((current) => ({ ...current, [name]: listed }));
    } catch (error) {
      setServerTools((current) => current[name] ? current : { ...current, [name]: [] });
      throw error;
    } finally {
      setLoadingTools(undefined);
      await refresh();
    }
  }

  async function save(change: () => Promise<unknown>, message: string) {
    if (busy()) return;
    setError(undefined);
    setBusy(true);
    try {
      if (isFailure(await change())) throw new Error("MCP setting was not saved.");
    } catch {
      setError(message);
    } finally {
      setBusy(false);
    }
  }

  const groups = createMemo<PluginGroup[]>(() => {
    const grouped = new Map<string, PluginGroup>();
    const group = (plugin: string) => {
      let found = grouped.get(plugin);
      if (!found) grouped.set(plugin, found = { plugin, functions: [], sources: [], on: 0, total: 0 });
      return found;
    };
    for (const tool of tools.data() ?? []) {
      const found = group(tool.plugin);
      found.functions.push(tool);
      found.total++;
      if (tool.enabled) found.on++;
    }
    for (const tool of sourceTools()) {
      const found = group(tool.plugin);
      found.sources.push(tool);
      found.total++;
      if (tool.enabled) found.on++;
    }
    return [...grouped.values()].sort((a, b) => a.plugin.localeCompare(b.plugin));
  });

  const actions = {
    refresh,
    loadTools: (name: string) => save(() => loadTools(name), "Could not list this server’s tools."),
    setMcp: (enabled: boolean) =>
      save(() => client.mutation(api.settings.setEnabled, { enabled }), "Could not update MCP status."),
    setServer: (name: string, enabled: boolean) => save(async () => {
      if (isFailure(await client.action(api.servers.setServer, { name, enabled }))) throw new Error();
      if (serverTools()[name]) await loadTools(name);
      else await refresh();
    }, enabled ? "Could not turn on this server’s tools." : "Could not turn off this server."),
    setServerTool: (name: string, tool: ServerTool, enabled: boolean) => save(async () => {
      const result = await client.action(api.servers.setTool, {
        name, tool: tool.name, enabled,
        ...(enabled && { reviewed: [{ name: tool.name, fingerprint: tool.fingerprint }] }),
      });
      if (isFailure(result)) throw new Error();
      await loadTools(name);
      if (result.changed.length) setError("This tool changed again. Refresh to see its current definition.");
    }, "Could not change this tool."),
    acknowledge: (names: readonly string[], tool?: string) => save(async () => {
      for (const name of names)
        if (isFailure(await client.action(api.servers.acknowledge, { name, ...(tool !== undefined && { tool }) })))
          throw new Error();
      setServerTools((current) => ({
        ...current,
        ...Object.fromEntries(names.flatMap((name) => current[name] ? [[name, current[name].map((item) =>
          tool === undefined || item.name === tool ? { ...item, changed: false } : item)]] : [])),
      }));
      await refresh();
    }, "Could not acknowledge this change."),
    setPlugin: (group: PluginGroup, enabled: boolean) => save(async () => {
      if (group.functions.length &&
          isFailure(await client.mutation(api.settings.setPlugin, { plugin: group.plugin, enabled }))) throw new Error();
      for (const tool of group.sources.filter((tool) => tool.enabled !== enabled))
        if (isFailure(await client.action(api.sources.set, { name: tool.name, enabled }))) throw new Error();
      if (group.sources.length) await loadSources();
    }, "Could not change this plugin’s tools."),
    setFunction: (tool: Tool, enabled: boolean) => save(() => client.mutation(api.settings.setTool, {
      scope: "function", name: tool.functionName, enabled,
    }), "Could not change this tool."),
    setSource: (tool: SourceTool, enabled: boolean) => save(async () => {
      if (isFailure(await client.action(api.sources.set, { name: tool.name, enabled }))) throw new Error();
      await loadSources();
    }, "Could not change this plugin tool."),
    saveServer: (args: ArgsOf<typeof api.servers.set>) => save(async () => {
      if (isFailure(await client.action(api.servers.set, args))) throw new Error();
      // An empty list means discovery completed. Invalidate instead so the
      // detail pane fetches definitions for the newly saved registration.
      setServerTools((current) => {
        const next = { ...current };
        delete next[args.name];
        return next;
      });
      if (attempt()?.name === args.name) setAttempt(undefined);
      await refresh();
      setSelection({ kind: "server", name: args.name });
    }, "Could not save this server. Check the name, address, command and secret fields."),
    remove: (name: string) => save(async () => {
      if (isFailure(await client.action(api.servers.remove, { name }))) throw new Error();
      if (attempt()?.name === name) setAttempt(undefined);
      setServerTools((current) => ({ ...current, [name]: [] }));
      setSelection({ kind: "overview" });
      await refresh();
    }, "Could not remove this server."),
    connect: (server: HttpServer) => save(async () => {
      try {
        const result = await client.action(api.oauth.start, { name: server.name });
        if (isFailure(result)) throw new Error();
        const authorize = destination(result.authorize, server.url).href;
        setAttempt({ name: server.name, ...result, authorize });
        setPasted("");
        setSelection({ kind: "server", name: server.name });
        const desktop = globalThis as typeof globalThis & {
          isTauri?: boolean;
          __TAURI_INTERNALS__?: { invoke?: (command: string, args: { url: string }) => Promise<unknown> };
        };
        if (desktop.isTauri && authorize.startsWith("https:"))
          await desktop.__TAURI_INTERNALS__?.invoke?.("sign_in_open_browser", { url: authorize }).catch(() => {});
      } finally {
        await refresh();
      }
    }, "Could not connect this server."),
    disconnect: (name: string) => save(async () => {
      if (isFailure(await client.action(api.oauth.disconnect, { name }))) throw new Error();
      if (attempt()?.name === name) setAttempt(undefined);
      setServerTools((current) => ({ ...current, [name]: [] }));
      await refresh();
    }, "Could not disconnect this server."),
    finishPasted: (flow: Attempt) =>
      save(() => finishOAuth(flow, pasted().trim()), "Could not finish OAuth with that code or address."),
  };

  async function finishOAuth(flow: Attempt, value?: string) {
    let extra: { code?: string; state?: string; iss?: string } = {};
    if (value) {
      if (/^https?:\/\//i.test(value)) {
        const url = new URL(value);
        if (url.origin + url.pathname !== flow.redirect || !url.searchParams.get("state"))
          throw new Error("Paste the return address for this connection.");
        extra = { code: url.searchParams.get("code") ?? "", state: url.searchParams.get("state") ?? "",
          iss: url.searchParams.get("iss") ?? undefined };
      } else extra = { code: value };
    }
    const result = await client.action(api.oauth.finish, { name: flow.name, hash: flow.hash, ...extra });
    if (isFailure(result)) throw new Error();
    setAttempt(undefined);
    setPasted("");
    await refresh();
    await loadTools(flow.name).catch(() => {});
  }

  createEffect(() => returned.data() && !busy() && attempt(), (flow) => {
    if (flow) void save(async () => {
      try { await finishOAuth(flow); }
      finally { setAttempt(undefined); await refresh(); }
    }, "Could not finish OAuth. Start a new connection and try again.");
  });

  void loadSources().catch(() => {});
  void refresh().catch(() => setError("Could not read the registered servers on this device."));

  const reaching = createMemo(() => {
    const live = (servers() ?? []).filter((server) => !server.off && !signedOut(server));
    const fromServers = live.reduce((sum, server) => sum + server.tools.on, 0);
    const plugins = groups().filter((group) => group.on > 0);
    const fromPlugins = plugins.reduce((sum, group) => sum + group.on, 0);
    return { fromServers, servers: live.filter((server) => server.tools.on > 0).length, fromPlugins, plugins: plugins.length };
  });

  return {
    mcpState, recent, servers, serverTools, loadingTools, error, setError, busy, selection, setSelection,
    search, setSearch, attempt, pasted, setPasted, groups, reaching, actions,
  };
}

export type Controller = ReturnType<typeof createController>;
