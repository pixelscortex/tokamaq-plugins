import { For, Show, createEffect, createMemo, createSignal } from "solid-js";
import { useClient, useQuery, view } from "@tokamaq/sdk/client";
import { Button, Collapsible, Input, ScrollArea, Select, StatusIcon, Switch, Textarea } from "@tokamaq/ui";
import { isFailure, type ArgsOf, type ResultOf } from "@tokamaq/sdk";
import { destination } from "../destinations";
import { api } from "../server/_generated/api";

type Server = Extract<ResultOf<typeof api.servers.list>, readonly unknown[]>[number];
type Tool = ResultOf<typeof api.settings.tools>[number];
type SourceTool = Extract<ResultOf<typeof api.sources.list>, readonly unknown[]>[number];
type ServerTool = Extract<ResultOf<typeof api.servers.tools>, readonly unknown[]>[number];
type Attempt = Extract<ResultOf<typeof api.oauth.start>, { authorize: string }> & { name: string };
type Auth = "none" | "bearer" | "oauth";
const authOptions: { value: Auth; label: string }[] = [
  { value: "none", label: "None" }, { value: "bearer", label: "Bearer token" }, { value: "oauth", label: "OAuth" },
];
const connectionLabel = {
  "connected": "Connected", "connecting": "Connecting", "not-connected": "Not connected",
  "needs-attention": "Needs attention", "ready": "Ready",
};

const MCP_ICON =
  "M15.688 2.343a2.588 2.588 0 00-3.61 0l-9.626 9.44a.863.863 0 01-1.203 0 .823.823 0 010-1.18l9.626-9.44a4.313 4.313 0 016.016 0 4.116 4.116 0 011.204 3.54 4.3 4.3 0 013.609 1.18l.05.05a4.115 4.115 0 010 5.9l-8.706 8.537a.274.274 0 000 .393l1.788 1.754a.823.823 0 010 1.18.863.863 0 01-1.203 0l-1.788-1.753a1.92 1.92 0 010-2.754l8.706-8.538a2.47 2.47 0 000-3.54l-.05-.049a2.588 2.588 0 00-3.607-.003l-7.172 7.034-.002.002-.098.097a.863.863 0 01-1.204 0 .823.823 0 010-1.18l7.273-7.133a2.47 2.47 0 00-.003-3.537z M14.485 4.703a.823.823 0 000-1.18.863.863 0 00-1.204 0l-7.119 6.982a4.115 4.115 0 000 5.9 4.314 4.314 0 006.016 0l7.12-6.982a.823.823 0 000-1.18.863.863 0 00-1.204 0l-7.119 6.982a2.588 2.588 0 01-3.61 0 2.47 2.47 0 010-3.54l7.12-6.982z";

export const Settings = view({ route: "/", title: "MCP", icon: MCP_ICON }, () => {
  const client = useClient();
  const mcpState = useQuery(client, api.settings.state, () => ({}));
  const tools = useQuery(client, api.settings.tools, () => ({}));
  const recent = useQuery(client, api.activity.recent, () => ({}));
  const [servers, setServers] = createSignal<Server[]>();
  const [error, setError] = createSignal<string>();
  const [busy, setBusy] = createSignal(false);
  const [editing, setEditing] = createSignal<Server | "new">();
  const [filter, setFilter] = createSignal("");
  const [sourceTools, setSourceTools] = createSignal<SourceTool[]>([]);
  const [serverTools, setServerTools] = createSignal<Record<string, ServerTool[]>>({});
  const [loadingTools, setLoadingTools] = createSignal<string>();
  const [attempt, setAttempt] = createSignal<Attempt>();
  const [pasted, setPasted] = createSignal("");
  const returned = useQuery(client, api["oauth-pending"].status, () => ({ hash: attempt()?.hash ?? "" }));

  async function loadTools(name: string) {
    setLoadingTools(name);
    try {
      const tools = await client.action(api.servers.tools, { name });
      if (isFailure(tools)) {
        setServerTools((current) => ({ ...current, [name]: [] }));
        throw new Error();
      }
      setServerTools((current) => ({ ...current, [name]: tools }));
    } finally {
      setLoadingTools(undefined);
      await refresh();
    }
  }

  async function changeTools(name: string, enabled: boolean, tools: readonly ServerTool[], tool?: string) {
    const reviewed = enabled ? tools.map(({ name, fingerprint }) => ({ name, fingerprint })) : undefined;
    const result = await client.action(api.servers.setTool, {
      name, enabled, ...(tool !== undefined && { tool }), ...(reviewed !== undefined && { reviewed }),
    });
    if (isFailure(result)) throw new Error();
    await loadTools(name);
    if (result.changed.length) setError("Some tools changed. Review the current definitions before turning them on.");
  }

  async function loadSources() {
    const tools = await client.action(api.sources.list, {});
    if (!isFailure(tools)) setSourceTools(tools);
  }

  async function connect(server: Extract<Server, { type: "http" }>) {
    const { name } = server;
    const result = await client.action(api.oauth.start, { name });
    if (isFailure(result)) throw new Error();
    const authorize = destination(result.authorize, server.url).href;
    setAttempt({ name, ...result, authorize });
    setPasted("");
    await refresh();
    const desktop = globalThis as typeof globalThis & {
      isTauri?: boolean;
      __TAURI_INTERNALS__?: { invoke?: (command: string, args: { url: string }) => Promise<unknown> };
    };
    if (desktop.isTauri && authorize.startsWith("https:")) {
      await desktop.__TAURI_INTERNALS__?.invoke?.("sign_in_open_browser", { url: authorize }).catch(() => {});
    }
  }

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
  }

  createEffect(() => returned.data() && !busy() && attempt(), (flow) => {
    if (flow) void save(async () => {
      try { await finishOAuth(flow); }
      finally { setAttempt(undefined); await refresh(); }
    }, "Could not finish OAuth. Start a new connection and try again.");
  });
  const refresh = async () => {
    const listed = await client.action(api.servers.list, {});
    if (isFailure(listed)) throw new Error("Could not read registrations.");
    setServers(listed);
  };
  void loadSources().catch(() => {});
  void refresh().catch(() => setError("Could not read the registered servers on this device."));

  const groups = createMemo(() => {
    const matches = filter().trim().toLowerCase();
    const grouped = new Map<string, Tool[]>();
    for (const tool of tools.data() ?? []) {
      if (matches && !tool.functionName.toLowerCase().includes(matches)) continue;
      const group = grouped.get(tool.plugin) ?? [];
      group.push(tool);
      grouped.set(tool.plugin, group);
    }
    return grouped;
  });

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

  return (
    <ScrollArea class="min-h-0 flex-1">
      <main data-part="mcp-settings" class="mx-auto flex max-w-thread flex-col gap-8 px-8 py-8">
        <header class="flex items-start justify-between gap-4">
          <div class="flex flex-col gap-2">
            <h1 class="text-read font-semibold text-ink">MCP settings</h1>
            <p class="text-read text-ink-2">Choose the tools agents receive when a turn starts.</p>
          </div>
          <div class="flex items-center gap-2 pt-0.5">
            <span class="text-row text-ink-2">{(mcpState.data()?.enabled ?? true) ? "On" : "Off"}</span>
            <Switch
              aria-label="Enable MCP"
              checked={mcpState.data()?.enabled ?? true}
              disabled={busy()}
              onCheckedChange={(enabled) =>
                void save(() => client.mutation(api.settings.setEnabled, { enabled }), "Could not update MCP status.")
              }
            />
          </div>
        </header>
        <Show when={error()}>{(message) => <p role="alert" class="text-row text-removed">{message()}</p>}</Show>
        <section data-part="external-servers" class="flex flex-col gap-3">
          <div class="flex items-center justify-between gap-3">
            <h2 class="text-read font-semibold">Registered servers</h2>
            <Button variant="primary" onClick={() => setEditing("new")} disabled={busy() || Boolean(editing())}>
              Add server
            </Button>
          </div>
          <p class="text-row text-ink-2">Stored on this device. Only tools you turn on are available to agents.</p>
          <Show when={editing()} keyed>
            {(server) => <ServerForm
              server={server}
              busy={busy()}
              cancel={() => setEditing(undefined)}
              save={(args) => void save(async () => {
                if (isFailure(await client.action(api.servers.set, args))) throw new Error("Could not save server.");
                setServerTools((current) => ({ ...current, [args.name]: [] }));
                if (attempt()?.name === args.name) setAttempt(undefined);
                setEditing(undefined);
                await refresh();
              }, "Could not save this server. Check the name, address, command and secret fields.")}
            />}
          </Show>
          <For each={servers() ?? []} keyed={(server) => server.name}>
            {(server) => {
              const oauth = () => {
                const row = server();
                return row.type === "http" && row.auth === "oauth" ? row : undefined;
              };
              const canLoad = () => !oauth() || oauth()?.connection === "connected" || oauth()?.connection === "needs-attention";
              return <Collapsible.Root>
                <div class="flex flex-wrap items-center gap-2">
                  <Collapsible.Trigger variant="quiet" class="min-w-0 flex-1">
                    <div class="min-w-0 flex-1 text-start">
                      <p class="text-row">{server().name}</p>
                      <p class="truncate text-data text-ink-3">{serverAddress(server())}</p>
                    </div>
                  </Collapsible.Trigger>
                  <Show when={oauth()}>
                    {(row) => <>
                      <span class="text-label text-ink-2">{connectionLabel[row().connection]}</span>
                      <Show when={row().connection !== "connected"}>
                        <Button variant="outline" disabled={busy()} onClick={() => void save(async () => {
                          try { await connect(row()); } finally { await refresh(); }
                        }, "Could not connect this server.")}>Connect</Button>
                      </Show>
                      <Show when={row().connection !== "not-connected"}>
                        <Button variant="ghost" disabled={busy()} onClick={() => void save(async () => {
                          if (isFailure(await client.action(api.oauth.disconnect, { name: row().name }))) throw new Error();
                          if (attempt()?.name === row().name) setAttempt(undefined);
                          await refresh();
                        }, "Could not disconnect this server.")}>Disconnect</Button>
                      </Show>
                    </>}
                  </Show>
                  <Button variant="ghost" onClick={() => setEditing(server())} disabled={busy()}>Edit</Button>
                  <Button variant="ghost" onClick={() => void save(async () => {
                    if (isFailure(await client.action(api.servers.remove, { name: server().name }))) throw new Error();
                    if (attempt()?.name === server().name) setAttempt(undefined);
                    setServerTools((current) => ({ ...current, [server().name]: [] }));
                    setEditing(undefined);
                    await refresh();
                  }, "Could not remove this server.")} disabled={busy()}>Remove</Button>
                </div>
                <Show when={server().lastError}><p class="ps-4 text-label text-removed">{server().lastError}</p></Show>
                <Show when={attempt()?.name === server().name && attempt()}>
                  {(flow) => <form class="flex flex-col gap-2 py-2 ps-4" onSubmit={(event) => {
                    event.preventDefault();
                    void save(() => finishOAuth(flow(), pasted().trim()), "Could not finish OAuth with that code or address.");
                  }}>
                    <p class="text-label text-ink-2">Finish signing in in your browser. If the browser is on another device, paste the return address or the code.</p>
                    <Button variant="ghost" render={(attrs) => <a {...attrs} href={flow().authorize} target="_blank" rel="noopener noreferrer" />}>Open sign-in page</Button>
                    <div class="flex flex-wrap items-center gap-2">
                      <Input type="password" autocomplete="off" aria-label="Return address or code" placeholder="Return address or code"
                        value={pasted()} onInput={(event) => setPasted(event.currentTarget.value)} />
                      <Button type="submit" disabled={busy() || !pasted().trim()}>Finish connection</Button>
                    </div>
                  </form>}
                </Show>
                <Collapsible.Panel class="flex flex-col gap-2 py-2 ps-4">
                  <div class="flex flex-wrap gap-2">
                    <Button variant="ghost" disabled={!canLoad() || busy()} onClick={() => void save(
                      () => loadTools(server().name), "Could not list this server’s tools.")}>
                      {loadingTools() === server().name ? "Checking tools…" : "Refresh tools"}
                    </Button>
                    <Show when={serverTools()[server().name]?.length}>
                      <Button variant="ghost" disabled={busy()} onClick={() => void save(async () => {
                        await changeTools(server().name, true, serverTools()[server().name] ?? []);
                      }, "Could not turn on the server’s tools.")}>Turn on all tools</Button>
                    </Show>
                  </div>
                  <For each={serverTools()[server().name] ?? []} keyed={(tool) => tool.name}>
                    {(tool) => <div class="flex min-h-10 items-center gap-3">
                      <div class="min-w-0 flex-1">
                        <p class="break-all text-data">{tool().name}</p>
                        <Show when={tool().description}><p class="break-words text-label text-ink-2">{tool().description}</p></Show>
                        <p class="break-all text-data text-ink-3"><span class="text-label">Input: </span>{tool().inputSchema}</p>
                        <Show when={tool().changed}><p class="text-label text-ink-2">Changed. Review before turning back on.</p></Show>
                      </div>
                      <Switch aria-label={`Allow ${server().name}: ${tool().name}`} checked={tool().enabled} disabled={busy()}
                        onCheckedChange={(enabled) => void save(async () => {
                          await changeTools(server().name, enabled, [tool()], tool().name);
                        }, "Could not change this tool.")} />
                    </div>}
                  </For>
                  <p class="text-label text-ink-3">Sharing this server with plugins is unavailable on this Runner.</p>
                </Collapsible.Panel>
              </Collapsible.Root>;
            }}
          </For>
          <Show when={servers()?.length === 0}><p class="text-row text-ink-3">No servers registered.</p></Show>
        </section>
        <section data-part="plugin-tools" class="flex flex-col gap-3">
          <h2 class="text-read font-semibold">Plugin tools</h2>
          <p class="text-row text-ink-2">Plugin tools start on. Turn off any queries, mutations, or actions you don’t want agents to use.</p>
          <Input aria-label="Filter plugin tools" placeholder="Find a tool" value={filter()}
            onInput={(event) => setFilter(event.currentTarget.value)} />
          <For each={[...groups().keys()].sort()}>
            {(plugin) => {
              const entries = () => groups().get(plugin) ?? [];
              return <Collapsible.Root>
                <Collapsible.Trigger variant="quiet" class="w-full" trail={`${entries().length} tools`}>
                  {plugin}
                </Collapsible.Trigger>
                <Collapsible.Panel class="flex flex-col gap-2 ps-4">
                  <Show when={entries().some((tool) => tool.kind === "query")}>
                    <div class="flex justify-start">
                      <Button variant="ghost" onClick={() => void save(() => client.mutation(api.settings.enableQueries, {
                        plugin,
                      }), "Could not turn on the plugin’s queries.")} disabled={busy()}>
                        Turn on all queries
                      </Button>
                    </div>
                  </Show>
                  <For each={entries()} keyed={(tool) => tool.functionName}>
                    {(tool) => (
                      <div class="flex min-h-10 items-center gap-3">
                        <div class="min-w-0 flex-1">
                          <p class="break-all text-data">{tool().functionName}</p>
                          <p class="text-label text-ink-3">{tool().kind}</p>
                          <Show when={tool().crossThread}><p class="text-label text-ink-2">Can see other threads</p></Show>
                        </div>
                        <Switch aria-label={`Allow ${tool().functionName}`} checked={tool().enabled} disabled={busy()}
                          onCheckedChange={(enabled) => void save(() => client.mutation(api.settings.setTool, {
                            scope: "function", name: tool().functionName, enabled,
                          }), "Could not change this tool.")} />
                      </div>
                    )}
                  </For>
                </Collapsible.Panel>
              </Collapsible.Root>;
            }}
          </For>
          <For each={sourceTools().filter(({ name }) => name.toLowerCase().includes(filter().trim().toLowerCase()))} keyed={(tool) => tool.name}>
            {(tool) => <div class="flex min-h-10 items-center gap-3">
              <div class="min-w-0 flex-1"><p class="break-all text-data">{tool().name}</p><p class="text-label text-ink-3">{tool().description}</p></div>
              <Switch aria-label={`Allow ${tool().name}`} checked={tool().enabled} disabled={busy()}
                onCheckedChange={(enabled) => void save(async () => {
                  if (isFailure(await client.action(api.sources.set, { name: tool().name, enabled }))) throw new Error();
                  await loadSources();
                }, "Could not change this plugin tool.")} />
            </div>}
          </For>
          <Show when={tools.data() && groups().size === 0 && !sourceTools().length}><p class="text-row text-ink-3">No matching tools.</p></Show>
        </section>
        <section data-part="recent-calls" class="flex flex-col gap-3">
          <h2 class="text-read font-semibold">Recent tool calls</h2>
          <Show when={recent.data()?.length === 0}><p class="text-row text-ink-3">No tool calls yet.</p></Show>
          <For each={recent.data()}>
            {(call) => (
              <div class="flex min-h-10 items-center gap-3">
                <StatusIcon status={call.ok ? "done" : "failed"} label={call.tool} />
                <div class="min-w-0 flex-1">
                  <p class="break-all text-data">{call.tool}</p>
                  <p class="truncate text-label text-ink-3">{call.turnId}</p>
                </div>
                <time class="shrink-0 text-label text-ink-3" datetime={new Date(call.at).toISOString()}>
                  {new Date(call.at).toLocaleTimeString()}
                </time>
              </div>
            )}
          </For>
        </section>
      </main>
    </ScrollArea>
  );
});

function serverAddress(server: Server) {
  return server.type === "http" ? server.url : server.command;
}

function ServerForm(props: {
  server: Server | "new";
  busy: boolean;
  cancel(): void;
  save(args: ArgsOf<typeof api.servers.set>): void;
}) {
  const existing = props.server === "new" ? undefined : props.server;
  const [type, setType] = createSignal(existing?.type ?? "http");
  const [auth, setAuth] = createSignal<Auth>(existing?.type === "http" ? existing.auth : "none");
  const [clientId, setClientId] = createSignal("");
  const [name, setName] = createSignal(existing?.name ?? "");
  const [url, setUrl] = createSignal(existing?.type === "http" ? existing.url : "");
  const [command, setCommand] = createSignal(existing?.type === "stdio" ? existing.command : "");
  const [args, setArgs] = createSignal(existing?.type === "stdio" ? existing.args.join("\n") : "");
  const [key, setKey] = createSignal("");
  const [value, setValue] = createSignal("");
  const [secrets, setSecrets] = createSignal<{ key: string; value: string }[]>([]);
  const [clear, setClear] = createSignal(false);
  function stageSecret() {
    if (key() && value()) {
      setSecrets((items) => [...items.filter((item) => item.key !== key()), { key: key(), value: value() }]);
      setKey("");
      setValue("");
    }
  }
  return (
    <form class="flex flex-col gap-3 py-3" onSubmit={(event) => {
      event.preventDefault();
      if (type() === "stdio") stageSecret();
      props.save({ name: name().trim(), server: type() === "http"
        ? { type: "http", url: url().trim(), auth: auth(),
          ...(auth() === "bearer" && value() && { bearer: value() }),
          ...(auth() === "oauth" && (clientId() || clear()) && { clientId: clientId().trim() }) }
        : { type: "stdio", command: command(), args: args() ? args().split("\n") : [],
            ...((clear() || secrets().length) && { env: secrets() }) } });
      setValue("");
    }}>
      <Input aria-label="Server name" placeholder="Server name" required readonly={Boolean(existing)} value={name()}
        onInput={(event) => setName(event.currentTarget.value)} />
      <div class="flex items-center gap-3 text-row">
        <Switch aria-label="Use stdio transport" checked={type() === "stdio"} onCheckedChange={(on) => {
          setType(on ? "stdio" : "http"); setValue(""); setClear(false);
        }} />
        <span>{type() === "stdio" ? "Stdio" : "HTTP"}</span>
      </div>
      <Show when={type() === "http"} fallback={
        <>
          <p class="text-row text-ink-2">A command you register runs as you and can read your files, including Tokamaq’s stored connections.</p>
          <Input aria-label="Command" placeholder="Command" required value={command()}
            onInput={(event) => setCommand(event.currentTarget.value)} />
          <Textarea aria-label="Arguments, one per line" placeholder="Arguments, one per line" value={args()}
            onInput={(event) => setArgs(event.currentTarget.value)} />
          <div class="flex flex-wrap items-center gap-2">
            <Input aria-label="Environment variable name" placeholder="Variable name" value={key()}
              onInput={(event) => setKey(event.currentTarget.value)} />
            <Input type="password" autocomplete="new-password" aria-label="Environment secret" placeholder="Secret value" value={value()}
              onInput={(event) => setValue(event.currentTarget.value)} />
            <Button type="button" onClick={stageSecret} disabled={!key() || !value()}>Add secret</Button>
          </div>
          <Show when={secrets().length > 0}><p class="text-label text-ink-3">{secrets().length} secrets ready to save.</p></Show>
        </>
      }>
        <Input aria-label="Server URL" placeholder="https://example.com/mcp" required value={url()}
          onInput={(event) => setUrl(event.currentTarget.value)} />
        <Select.Root items={authOptions} value={auth()} onValueChange={(value) => {
          if (value === "none" || value === "bearer" || value === "oauth") setAuth(value);
          setValue(""); setClear(false);
        }}>
          <Select.Label>Authentication</Select.Label>
          <Select.Trigger><Select.Value /></Select.Trigger>
          <Select.Content>
            <For each={authOptions}>{(option) => <Select.Item value={option.value}>{option.label}</Select.Item>}</For>
          </Select.Content>
        </Select.Root>
        <Show when={auth() === "bearer"}>
          <Input type="password" autocomplete="new-password" aria-label="Bearer secret" placeholder="Bearer secret" value={value()}
            required={existing?.type !== "http" || !existing.hasSecrets} onInput={(event) => setValue(event.currentTarget.value)} />
        </Show>
        <Show when={auth() === "oauth"}>
          <Input aria-label="OAuth client ID" placeholder="Client ID (if required)" value={clientId()}
            onInput={(event) => setClientId(event.currentTarget.value)} />
          <p class="text-label text-ink-3">The server must accept a loopback redirect.</p>
        </Show>
      </Show>
      <Show when={type() === "stdio" && Boolean(existing?.hasSecrets) || auth() === "oauth" && existing?.type === "http" && existing.hasClientId}>
        <div class="flex items-center gap-3 text-label text-ink-2">
          <Switch aria-label="Clear saved secrets" checked={clear()} onCheckedChange={setClear} />
          <span>Clear saved secrets</span>
        </div>
      </Show>
      <div class="flex justify-end gap-2">
        <Button type="button" variant="ghost" onClick={props.cancel}>Cancel</Button>
        <Button type="submit" disabled={props.busy}>Save server</Button>
      </div>
    </form>
  );
}
