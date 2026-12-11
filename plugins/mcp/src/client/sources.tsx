import { For, Show, createMemo, onCleanup } from "solid-js";
import { Button, ScrollArea } from "@tokamaq/ui";
import type { Controller } from "./controller";
import { CountSwitch, FindField, SourceRow, glyphs, matches, oauthOf, plural, serverAddress, signedOut, type Server } from "./shared";

function serverCount(server: Server) {
  if (server.off) return "Off";
  return server.tools.total ? `${server.tools.on} of ${server.tools.total}` : "";
}

/** The left column: one search, the registered servers, and plugin tools grouped by plugin. */
export function Sources(props: { ctl: Controller }) {
  const ctl = props.ctl;
  let find: HTMLInputElement | undefined;
  const servers = createMemo(() =>
    (ctl.servers() ?? []).filter((server) => matches(ctl.search(), server.name, serverAddress(server))));
  const groups = createMemo(() => ctl.groups().filter((group) => matches(ctl.search(), group.plugin,
    ...group.functions.map((tool) => tool.functionName), ...group.sources.map((tool) => tool.name))));
  const key = (event: KeyboardEvent) => {
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "f" && find?.isConnected) {
      event.preventDefault();
      find.focus();
    }
  };
  globalThis.addEventListener("keydown", key);
  onCleanup(() => globalThis.removeEventListener("keydown", key));
  const selected = (kind: "server" | "plugin", name: string) => {
    const current = ctl.selection();
    return current.kind === kind && (current.kind === "server" ? current.name : current.kind === "plugin" ? current.plugin : "") === name;
  };
  return (
    <nav aria-label="MCP sources" class="flex min-h-0 w-[376px] shrink-0 flex-col gap-5 px-2 pt-2 pb-4">
      <FindField ref={(element) => { find = element; }} label="Find a server, plugin or tool"
        placeholder="Find a server, plugin or tool" value={ctl.search()} onInput={ctl.setSearch}
        trail={<kbd class="text-data text-ink-3">⌘F</kbd>} />
      <ScrollArea class="min-h-0 flex-1">
        <div class="flex flex-col gap-5">
          <section data-part="external-servers" class="flex flex-col gap-[2px]">
            <div class="flex h-[28px] shrink-0 items-center justify-between px-3">
              <h2 class="text-label text-ink-3">Registered servers</h2>
              <span class="text-data text-ink-3">{ctl.servers()?.length ?? 0} · this device</span>
            </div>
            <For each={servers()} keyed={(server) => server.name}>
              {(server) => (
                <SourceRow
                  icon={signedOut(server()) || server().lastError ? glyphs.warn : glyphs.done}
                  iconClass={signedOut(server()) || server().lastError ? "text-warn" : undefined}
                  title={server().name}
                  muted={server().off}
                  selected={selected("server", server().name)}
                  onSelect={() => ctl.setSelection({ kind: "server", name: server().name })}
                  subtitle={signedOut(server())
                    ? <span class="text-label text-ink-2">{oauthOf(server())?.connection === "connecting" ? "Signing in" : "Signed out"}</span>
                    : <span class="text-data text-ink-3">{serverAddress(server())}</span>}
                  trail={
                    <Show when={oauthOf(server()) && signedOut(server()) && oauthOf(server())} fallback={
                      <CountSwitch count={serverCount(server())} muted={server().off}
                        label={`Turn ${server().name} tools on or off`} checked={!server().off} disabled={ctl.busy()}
                        onChange={(on) => void ctl.actions.setServer(server().name, on)} />
                    }>
                      {(http) => <Button class="-my-[6px] w-[80px]" disabled={ctl.busy()}
                        onClick={() => void ctl.actions.connect(http())}>Connect</Button>}
                    </Show>
                  }
                />
              )}
            </For>
            <Show when={ctl.servers()?.length === 0}>
              <p class="px-3 py-2 text-row text-ink-3">No servers yet. Add one to give agents its tools.</p>
            </Show>
          </section>
          <section data-part="plugin-tools" class="flex flex-col gap-[2px]">
            <div class="flex h-[28px] shrink-0 items-center justify-between px-3">
              <h2 class="text-label text-ink-3">Plugin tools</h2>
              <span class="text-data text-ink-3">{plural(ctl.groups().length, "plugin")}</span>
            </div>
            <For each={groups()} keyed={(group) => group.plugin}>
              {(group) => (
                <SourceRow
                  icon={glyphs.plugin}
                  title={group().plugin}
                  muted={group().on === 0}
                  selected={selected("plugin", group().plugin)}
                  onSelect={() => ctl.setSelection({ kind: "plugin", plugin: group().plugin })}
                  trail={<CountSwitch count={group().on ? `${group().on} of ${group().total}` : "Off"} muted={group().on === 0}
                    label={`Turn ${group().plugin} tools on or off`} checked={group().on > 0} disabled={ctl.busy()}
                    onChange={(on) => void ctl.actions.setPlugin(group(), on)} />}
                />
              )}
            </For>
            <Show when={ctl.search() && !servers().length && !groups().length}>
              <p class="px-3 py-2 text-row text-ink-3">Nothing matches.</p>
            </Show>
          </section>
        </div>
      </ScrollArea>
    </nav>
  );
}
