import { For, Show, createEffect, createMemo, createSignal } from "solid-js";
import { Button, Icon, Input, Menu, Switch, cn } from "@tokamaq/ui";
import type { Controller } from "./controller";
import { SchemaButton, SchemaDialog } from "./schema-dialog";
import {
  FindField, Segments, connectionLabel, fields, glyphs, matches, oauthOf, plural, signedOut,
  type Server, type ServerTool,
} from "./shared";

type Filter = "all" | "on" | "off" | "changed";

function transport(server: Server) {
  if (server.type === "stdio") return "stdio";
  return server.auth === "oauth" ? "HTTP, OAuth" : server.auth === "bearer" ? "HTTP, bearer token" : "HTTP, no sign-in";
}

/** A registered server: its state and actions, a bulk switch, and its tools. */
export function ServerDetail(props: { ctl: Controller; server: Server; filter?: Filter }) {
  const ctl = props.ctl;
  const name = () => props.server.name;
  const [filter, setFilter] = createSignal<Filter>(props.filter ?? "all");
  const [query, setQuery] = createSignal("");
  const [open, setOpen] = createSignal<string>();
  const [schema, setSchema] = createSignal<ServerTool>();
  const tools = () => ctl.serverTools()[name()];
  const canLoad = () => !props.server.off && !signedOut(props.server);

  createEffect(() => canLoad() && tools() === undefined && !ctl.busy() ? name() : undefined, (server) => {
    if (server) void ctl.actions.loadTools(server);
  });

  const counts = createMemo(() => {
    const list = tools() ?? [];
    const on = list.filter((tool) => tool.enabled).length;
    return { all: list.length, on, off: list.length - on, changed: list.filter((tool) => tool.changed).length };
  });
  const shown = createMemo(() => (tools() ?? []).filter((tool) => matches(query(), tool.name, tool.description) &&
    (filter() === "all" || (filter() === "on" ? tool.enabled : filter() === "off" ? !tool.enabled : tool.changed)))
    .sort((a, b) => Number(b.changed) - Number(a.changed)));
  const total = () => tools()?.length ?? props.server.tools.total;
  const onCount = () => tools() ? counts().on : props.server.tools.on;
  const switchLabel = () => props.server.off ? "Server off"
    : onCount() === total() ? `All ${plural(total(), "tool")} on` : `${onCount()} of ${plural(total(), "tool")} on`;

  return (
    <div class="flex min-h-0 flex-1 flex-col gap-5">
      <header class="flex shrink-0 items-center justify-between gap-4">
        <div class="flex min-w-0 flex-col gap-1">
          <h2 class="truncate text-read font-semibold text-ink">{name()}</h2>
          <div class="flex min-w-0 items-center gap-2">
            <Icon path={signedOut(props.server) || props.server.lastError ? glyphs.warn : glyphs.done} size={14}
              class={signedOut(props.server) || props.server.lastError ? "text-warn" : "text-ink-3"} />
            <span class="shrink-0 text-row text-ink-2">
              {props.server.off ? "Off" : oauthOf(props.server) ? connectionLabel[oauthOf(props.server)!.connection]
                : props.server.lastError ? "Needs attention" : "Ready"}
            </span>
            <span class="min-w-0 truncate text-data text-ink-3">
              {props.server.type === "http" ? props.server.url : props.server.command}
            </span>
            <span class="shrink-0 text-row text-ink-3">· {transport(props.server)}</span>
          </div>
        </div>
        <div class="flex shrink-0 items-center gap-1">
          <Button variant="ghost" icon={glyphs.refresh} disabled={!canLoad() || ctl.busy()}
            onClick={() => void ctl.actions.loadTools(name())}>
            {ctl.loadingTools() === name() ? "Checking…" : "Refresh"}
          </Button>
          <Button variant="ghost" disabled={ctl.busy()}
            onClick={() => ctl.setSelection({ kind: "form", server: props.server })}>Edit</Button>
          <Menu.Root onAction={(value) => {
            if (value === "remove") void ctl.actions.remove(name());
            else if (value === "disconnect") void ctl.actions.disconnect(name());
          }}>
            <Menu.Trigger variant="ghost" icon={glyphs.more} label={`More actions for ${name()}`} disabled={ctl.busy()} />
            <Menu.Content>
              <Show when={oauthOf(props.server) && oauthOf(props.server)!.connection !== "not-connected"}>
                <Menu.Item value="disconnect">Disconnect</Menu.Item>
                <Menu.Separator />
              </Show>
              <Menu.Item value="remove" destructive>Remove server</Menu.Item>
            </Menu.Content>
          </Menu.Root>
          <label class="flex h-8 shrink-0 items-center gap-[10px] ps-3 text-row text-ink-2">
            {switchLabel()}
            <Switch aria-label={`Turn every ${name()} tool on or off`} checked={!props.server.off}
              disabled={ctl.busy() || signedOut(props.server)}
              onCheckedChange={(on) => void ctl.actions.setServer(name(), on)} />
          </label>
        </div>
      </header>
      <Show when={props.server.lastError}>
        {(message) => <p role="alert" class="text-row text-removed">{message()}</p>}
      </Show>
      <Show when={oauthOf(props.server) && signedOut(props.server) && oauthOf(props.server)}>
        {(http) => <SignIn ctl={ctl} server={http()} />}
      </Show>
      <Show when={canLoad()} fallback={
        <Show when={props.server.off}>
          <p class="text-row text-ink-3">This server is off. Turn it on to give agents its tools again.</p>
        </Show>
      }>
        <div class="flex shrink-0 items-center gap-4">
          <FindField class="w-[240px]" label={`Find in ${name()} tools`} placeholder={`Find in ${plural(counts().all, "tool")}`}
            value={query()} onInput={setQuery} />
          <Segments label="Show tools" value={filter()} onChange={setFilter} options={[
            { value: "all", label: "All", count: counts().all },
            { value: "on", label: "On", count: counts().on },
            { value: "off", label: "Off", count: counts().off },
            { value: "changed", label: "Changed", count: counts().changed },
          ]} />
          <Show when={counts().changed}>
            <Button class="ms-auto" disabled={ctl.busy()} onClick={() => {
              if (filter() === "changed") setFilter("all");
              void ctl.actions.acknowledge([name()]);
            }}>Acknowledge all</Button>
          </Show>
        </div>
        <div class="flex min-h-0 flex-col" data-part="server-tools">
          <Show when={tools() === undefined || ctl.loadingTools() === name() && !tools()?.length}>
            <p class="py-2 text-row text-ink-3">Checking tools…</p>
          </Show>
          <Show when={tools()?.length === 0 && ctl.loadingTools() !== name()}>
            <p class="py-2 text-row text-ink-3">This server lists no tools.</p>
          </Show>
          <For each={shown()} keyed={(tool) => tool.name}>
            {(tool) => <ToolRow ctl={ctl} server={name()} tool={tool()} open={open() === tool().name}
              onToggle={() => setOpen(open() === tool().name ? undefined : tool().name)}
              onSchema={() => setSchema(tool())} />}
          </For>
        </div>
      </Show>
      <Show when={schema()}>
        {(tool) => <SchemaDialog open server={name()} tool={tool().name} schema={tool().inputSchema}
          onOpenChange={(next) => { if (!next) setSchema(undefined); }} />}
      </Show>
    </div>
  );
}

function ToolRow(props: { ctl: Controller; server: string; tool: ServerTool; open: boolean; onToggle(): void; onSchema(): void }) {
  const inputs = createMemo(() => fields(props.tool.inputSchema));
  return (
    <div class="flex shrink-0 flex-col">
      <div class="relative flex h-10 shrink-0 items-center gap-3">
        <span class={cn("flex size-4 shrink-0 items-center justify-center", props.tool.changed ? "text-warn" : "text-ink-3")}>
          <Icon path={props.tool.changed ? glyphs.warn : props.open ? glyphs.chevronDown : glyphs.chevronRight}
            size={props.tool.changed ? 16 : 14} />
        </span>
        <button type="button" aria-expanded={props.open ? "true" : "false"}
          class={cn("w-[200px] shrink-0 cursor-pointer truncate text-start text-data font-medium focus-ring rounded-xs",
            "after:absolute after:inset-0", props.tool.enabled ? "text-ink" : "text-ink-3")}
          onClick={() => props.onToggle()}>
          {props.tool.name}
        </button>
        <span class="min-w-0 flex-1 truncate text-row text-ink-2">
          {props.tool.changed ? "Its definition changed. Still on." : props.tool.description}
        </span>
        <Show when={props.tool.changed && !props.open} fallback={
          <span class="relative w-[72px] shrink-0 text-end text-data text-ink-3">{plural(inputs().length, "input")}</span>
        }>
          <Button class="relative" disabled={props.ctl.busy()}
            onClick={() => void props.ctl.actions.acknowledge([props.server], props.tool.name)}>Acknowledge</Button>
        </Show>
        <Switch class="relative" aria-label={`Allow ${props.server}: ${props.tool.name}`} checked={props.tool.enabled}
          disabled={props.ctl.busy()} onCheckedChange={(on) => void props.ctl.actions.setServerTool(props.server, props.tool, on)} />
      </div>
      <Show when={props.open}>
        <div class="flex flex-col gap-4 ps-[28px] pt-1 pb-5">
          <Show when={props.tool.description}>
            <p class="max-w-[640px] text-row text-ink-2">{props.tool.description}</p>
          </Show>
          <Show when={inputs().length} fallback={<p class="text-row text-ink-3">No inputs.</p>}>
            <div role="table" aria-label={`${props.tool.name} inputs`} class="flex flex-col rounded-sm surface-card px-4 py-1">
              <For each={inputs()}>
                {(field) => <div role="row" class="flex h-8 shrink-0 items-center gap-4">
                  <span role="cell" class="w-[144px] shrink-0 truncate text-data text-ink">{field.name}</span>
                  <span role="cell" class="w-[112px] shrink-0 truncate text-data text-ink-2">{field.type}</span>
                  <span role="cell" class="w-[72px] shrink-0 text-label text-ink-2">{field.required ? "Required" : "Optional"}</span>
                  <span role="cell" class={cn("min-w-0 flex-1 truncate text-ink-3", field.noteMono ? "text-data" : "text-label")}>
                    {field.note}
                  </span>
                </div>}
              </For>
            </div>
          </Show>
          <div class="flex items-center gap-1">
            <SchemaButton schema={props.tool.inputSchema} onOpen={() => props.onSchema()} />
            <Show when={props.tool.changed}>
              <Button variant="ghost" disabled={props.ctl.busy()}
                onClick={() => void props.ctl.actions.acknowledge([props.server], props.tool.name)}>Acknowledge</Button>
            </Show>
          </div>
        </div>
      </Show>
    </div>
  );
}

function SignIn(props: { ctl: Controller; server: Extract<Server, { type: "http" }> }) {
  const ctl = props.ctl;
  const flow = () => ctl.attempt()?.name === props.server.name ? ctl.attempt() : undefined;
  return (
    <div class="flex shrink-0 flex-col gap-3 rounded-sm surface-card p-4">
      <p class="text-row text-ink">Sign in to give agents this server’s tools.</p>
      <p class="text-label text-ink-2">Its tools are held back from agents until you connect.</p>
      <Show when={flow()} fallback={
        <div><Button variant="primary" disabled={ctl.busy()} onClick={() => void ctl.actions.connect(props.server)}>Connect</Button></div>
      }>
        {(attempt) => <form class="flex flex-col gap-2" onSubmit={(event) => {
          event.preventDefault();
          void ctl.actions.finishPasted(attempt());
        }}>
          <p class="text-label text-ink-2">Finish signing in in your browser. If the browser is on another device, paste the return address or the code.</p>
          <div class="flex flex-wrap items-center gap-2">
            <Button variant="ghost" render={(attrs) => <a {...attrs} href={attempt().authorize} target="_blank" rel="noopener noreferrer" />}>Open sign-in page</Button>
            <Input class="min-w-[240px] flex-1" type="password" autocomplete="off" aria-label="Return address or code"
              placeholder="Return address or code" value={ctl.pasted()} onInput={(event) => ctl.setPasted(event.currentTarget.value)} />
            <Button type="submit" disabled={ctl.busy() || !ctl.pasted().trim()}>Finish connection</Button>
          </div>
        </form>}
      </Show>
    </div>
  );
}
