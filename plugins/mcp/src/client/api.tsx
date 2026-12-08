import { For, Show, createMemo, createSignal } from "solid-js";
import { useClient, useQuery, view } from "@tokamaq/sdk/client";
import { Button, Collapsible, Input, ScrollArea, StatusIcon, Switch, Textarea } from "@tokamaq/ui";
import { isFailure, type ArgsOf, type ResultOf } from "@tokamaq/sdk";
import { api } from "../server/_generated/api";

type Server = Extract<ResultOf<typeof api.servers.list>, readonly unknown[]>[number];
type Tool = ResultOf<typeof api.settings.tools>[number];

export const Settings = view({ route: "/", title: "MCP", icon: "M8 3a1 1 0 0 1 1 1v3h6V4a1 1 0 1 1 2 0v3h1a1 1 0 1 1 0 2h-1v3a5 5 0 0 1-4 4.9V20a1 1 0 1 1-2 0v-3.1A5 5 0 0 1 7 12V9H6a1 1 0 0 1 0-2h1V4a1 1 0 0 1 1-1ZM9 9v3a3 3 0 1 0 6 0V9H9Z" }, () => {
  const client = useClient();
  const tools = useQuery(client, api.settings.tools, () => ({}));
  const recent = useQuery(client, api.activity.recent, () => ({}));
  const [servers, setServers] = createSignal<Server[]>();
  const [error, setError] = createSignal<string>();
  const [busy, setBusy] = createSignal(false);
  const [editing, setEditing] = createSignal<Server | "new">();
  const [filter, setFilter] = createSignal("");
  const refresh = async () => {
    const listed = await client.action(api.servers.list, {});
    if (isFailure(listed)) throw new Error("Could not read registrations.");
    setServers(listed);
  };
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
        <header class="flex flex-col gap-2">
          <h1 class="text-read font-semibold text-ink">MCP settings</h1>
          <p class="text-read text-ink-2">Choose the tools agents receive when a turn starts.</p>
        </header>
        <Show when={error()}>{(message) => <p role="alert" class="text-row text-removed">{message()}</p>}</Show>
        <section data-part="external-servers" class="flex flex-col gap-3">
          <div class="flex items-center justify-between gap-3">
            <h2 class="text-read font-semibold">Registered servers</h2>
            <Button variant="primary" onClick={() => setEditing("new")} disabled={busy() || Boolean(editing())}>
              Add server
            </Button>
          </div>
          <p class="text-row text-ink-2">Stored on this device. The CLI connects during each turn.</p>
          <Show when={editing()} keyed>
            {(server) => <ServerForm
              server={server}
              busy={busy()}
              cancel={() => setEditing(undefined)}
              save={(args) => void save(async () => {
                if (isFailure(await client.action(api.servers.set, args))) throw new Error("Could not save server.");
                setEditing(undefined);
                await refresh();
              }, "Could not save this server. Check the name, address, command and secret fields.")}
            />}
          </Show>
          <For each={servers()}>
            {(server) => (
              <div class="flex min-h-10 items-center gap-3">
                <StatusIcon status={server.state === "failed" ? "failed" : "done"}
                  label={`${server.name}, ${server.state === "configured" ? "registered" : "last call"}`} />
                <div class="min-w-0 flex-1">
                  <p class="text-row">{server.name}</p>
                  <p class="truncate text-data text-ink-3">{server.type === "http" ? server.url : server.command}</p>
                  <Show when={server.lastError}><p class="text-label text-removed">{server.lastError}</p></Show>
                </div>
                <Button variant="ghost" onClick={() => setEditing(server)} disabled={busy()}>Edit</Button>
                <Button variant="ghost" onClick={() => void save(async () => {
                  if (isFailure(await client.action(api.servers.remove, { name: server.name }))) throw new Error("Could not remove server.");
                  setEditing(undefined);
                  await refresh();
                }, "Could not remove this server.")} disabled={busy()}>Remove</Button>
              </div>
            )}
          </For>
          <Show when={servers()?.length === 0}><p class="text-row text-ink-3">No servers registered.</p></Show>
        </section>
        <section data-part="plugin-tools" class="flex flex-col gap-3">
          <h2 class="text-read font-semibold">Plugin tools</h2>
          <p class="text-row text-ink-2">Queries start enabled. Mutations and actions start disabled.</p>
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
                  <div class="flex min-h-10 items-center gap-3">
                    <span class="flex-1 text-label text-ink-2">Plugin default</span>
                    <Button variant="ghost" onClick={() => void save(() => client.mutation(api.settings.setTool, {
                      scope: "plugin", name: plugin, enabled: null,
                    }), "Could not reset the plugin default.")} disabled={busy() || entries()[0]?.pluginRule === null}>
                      Reset
                    </Button>
                    <Switch aria-label={`Allow all tools from ${plugin}`} checked={entries()[0]?.pluginRule === true}
                      disabled={busy()} onCheckedChange={(enabled) => void save(() => client.mutation(api.settings.setTool, {
                        scope: "plugin", name: plugin, enabled,
                      }), "Could not change the plugin default.")} />
                  </div>
                  <For each={entries()} keyed={(tool) => tool.functionName}>
                    {(tool) => (
                      <div class="flex min-h-10 items-center gap-3">
                        <div class="min-w-0 flex-1">
                          <p class="break-all text-data">{tool().functionName}</p>
                          <p class="text-label text-ink-3">{tool().kind}</p>
                        </div>
                        <Button variant="ghost" disabled={busy()} onClick={() => void save(() => client.mutation(api.settings.setTool, {
                          scope: "function", name: tool().functionName, enabled: null,
                        }), "Could not reset this tool.")}>Reset</Button>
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
          <Show when={tools.data() && groups().size === 0}><p class="text-row text-ink-3">No matching tools.</p></Show>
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

function ServerForm(props: {
  server: Server | "new";
  busy: boolean;
  cancel(): void;
  save(args: ArgsOf<typeof api.servers.set>): void;
}) {
  const existing = props.server === "new" ? undefined : props.server;
  const [type, setType] = createSignal(existing?.type ?? "http");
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
        ? { type: "http", url: url().trim(), ...((clear() || value()) && { bearer: value() }) }
        : { type: "stdio", command: command(), args: args() ? args().split("\n") : [],
            ...((clear() || secrets().length) && { env: secrets() }) } });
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
          <Input aria-label="Command" placeholder="Command" required value={command()}
            onInput={(event) => setCommand(event.currentTarget.value)} />
          <Textarea aria-label="Arguments, one per line" placeholder="Arguments, one per line" value={args()}
            onInput={(event) => setArgs(event.currentTarget.value)} />
          <div class="flex flex-wrap items-center gap-2">
            <Input aria-label="Environment variable name" placeholder="Variable name" value={key()}
              onInput={(event) => setKey(event.currentTarget.value)} />
            <Input type="password" aria-label="Environment secret" placeholder="Secret value" value={value()}
              onInput={(event) => setValue(event.currentTarget.value)} />
            <Button type="button" onClick={stageSecret} disabled={!key() || !value()}>Add secret</Button>
          </div>
          <Show when={secrets().length > 0}><p class="text-label text-ink-3">{secrets().length} secrets ready to save.</p></Show>
        </>
      }>
        <Input aria-label="Server URL" placeholder="https://example.com/mcp" required value={url()}
          onInput={(event) => setUrl(event.currentTarget.value)} />
        <Input type="password" aria-label="Bearer secret" placeholder="Bearer secret (optional)" value={value()}
          onInput={(event) => setValue(event.currentTarget.value)} />
      </Show>
      <Show when={Boolean(existing?.hasSecrets)}>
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
