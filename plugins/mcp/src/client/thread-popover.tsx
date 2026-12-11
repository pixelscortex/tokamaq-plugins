import { For, Show, createEffect, createMemo, createSignal, onCleanup } from "solid-js";
import { isFailure } from "@tokamaq/sdk";
import { useClient, useQuery } from "@tokamaq/sdk/client";
import { useRouter } from "@tokamaq/runtime/router";
import { Button, Icon, ScrollArea, Switch } from "@tokamaq/ui";
import { api } from "../server/_generated/api";
import { glyphs, signedOut, type Server, type SourceTool } from "./shared";

export const MCP_ICON =
  "M15.688 2.343a2.588 2.588 0 00-3.61 0l-9.626 9.44a.863.863 0 01-1.203 0 .823.823 0 010-1.18l9.626-9.44a4.313 4.313 0 016.016 0 4.116 4.116 0 011.204 3.54 4.3 4.3 0 013.609 1.18l.05.05a4.115 4.115 0 010 5.9l-8.706 8.537a.274.274 0 000 .393l1.788 1.754a.823.823 0 010 1.18.863.863 0 01-1.203 0l-1.788-1.753a1.92 1.92 0 010-2.754l8.706-8.538a2.47 2.47 0 000-3.54l-.05-.049a2.588 2.588 0 00-3.607-.003l-7.172 7.034-.002.002-.098.097a.863.863 0 01-1.204 0 .823.823 0 010-1.18l7.273-7.133a2.47 2.47 0 00-.003-3.537z M14.485 4.703a.823.823 0 000-1.18.863.863 0 00-1.204 0l-7.119 6.982a4.115 4.115 0 000 5.9 4.314 4.314 0 006.016 0l7.12-6.982a.823.823 0 000-1.18.863.863 0 00-1.204 0l-7.119 6.982a2.588 2.588 0 01-3.61 0 2.47 2.47 0 010-3.54l7.12-6.982z";

type PluginSummary = { plugin: string; on: number; total: number };

/**
 * Floating bottom-left MCP trigger and compact popover on an open thread stage.
 * Shows active servers and plugin tool groups with one-click thread-scoped switches.
 */
export function ThreadMcpFloating(props: { threadId: string }) {
  const client = useClient();
  const router = useRouter();
  const [open, setOpen] = createSignal(false);
  const [busy, setBusy] = createSignal(false);
  const [servers, setServers] = createSignal<Server[]>([]);
  const [sourceTools, setSourceTools] = createSignal<SourceTool[]>([]);

  const mcpState = useQuery(client, api.settings.state, () => ({}));
  const tools = useQuery(client, api.settings.tools, () => ({}));
  const overrides = useQuery(client, api.settings.threadOverrides, () => ({ threadId: props.threadId }));
  const live = useQuery(client, api.settings.threadActive, () => ({ threadId: props.threadId }));

  let root: HTMLDivElement | undefined;

  async function refreshRunnerSources() {
    const [listedServers, listedSources] = await Promise.all([
      client.action(api.servers.list, {}).catch(() => null),
      client.action(api.sources.list, {}).catch(() => null),
    ]);
    if (listedServers && !isFailure(listedServers)) setServers(listedServers);
    if (listedSources && !isFailure(listedSources)) setSourceTools(listedSources);
  }

  createEffect(
    () => props.threadId,
    () => {
      void refreshRunnerSources();
    },
  );

  createEffect(
    () => open(),
    (isOpen) => {
      if (!isOpen) return;
      void refreshRunnerSources();
      const onPointerDown = (event: PointerEvent) => {
        if (root && !root.contains(event.target as Node)) setOpen(false);
      };
      const onKeyDown = (event: KeyboardEvent) => {
        if (event.key === "Escape") setOpen(false);
      };
      document.addEventListener("pointerdown", onPointerDown);
      document.addEventListener("keydown", onKeyDown);
      onCleanup(() => {
        document.removeEventListener("pointerdown", onPointerDown);
        document.removeEventListener("keydown", onKeyDown);
      });
    },
  );

  const disabledServers = createMemo(
    () => new Set((overrides.data() ?? []).filter((row) => row.kind === "server" && !row.enabled).map((row) => row.name)),
  );
  const disabledPlugins = createMemo(
    () => new Set((overrides.data() ?? []).filter((row) => row.kind === "plugin" && !row.enabled).map((row) => row.name)),
  );

  const plugins = createMemo<PluginSummary[]>(() => {
    const grouped = new Map<string, PluginSummary>();
    const entry = (plugin: string) => {
      let found = grouped.get(plugin);
      if (!found) grouped.set(plugin, (found = { plugin, on: 0, total: 0 }));
      return found;
    };
    for (const tool of tools.data() ?? []) {
      const found = entry(tool.plugin);
      found.total++;
      if (tool.enabled) found.on++;
    }
    for (const tool of sourceTools()) {
      const found = entry(tool.plugin);
      found.total++;
      if (tool.enabled) found.on++;
    }
    return [...grouped.values()].sort((a, b) => a.plugin.localeCompare(b.plugin));
  });

  const masterEnabled = () => mcpState.data()?.enabled !== false;

  const activeSourceCount = createMemo(() => {
    if (!masterEnabled()) return 0;
    const activeServers = servers().filter((s) => !s.off && !signedOut(s) && !disabledServers().has(s.name)).length;
    const activePlugins = plugins().filter((p) => p.on > 0 && !disabledPlugins().has(p.plugin)).length;
    return activeServers + activePlugins;
  });

  const hasThreadOff = createMemo(() => disabledServers().size > 0 || disabledPlugins().size > 0);

  async function toggleSource(kind: "server" | "plugin", name: string, enabled: boolean) {
    if (busy()) return;
    setBusy(true);
    try {
      await client.mutation(api.settings.setThreadOverride, {
        threadId: props.threadId,
        kind,
        name,
        enabled,
      });
    } finally {
      setBusy(false);
    }
  }

  async function resetAll() {
    if (busy()) return;
    setBusy(true);
    try {
      await client.mutation(api.settings.clearThreadOverrides, { threadId: props.threadId });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div ref={(el) => (root = el)} class="pointer-events-none relative h-0 w-full">
      <div class="pointer-events-auto absolute top-4 left-4 z-20">
        <Show when={open()}>
          <div
            role="dialog"
            aria-label="Thread MCP sources"
            data-part="thread-mcp-popover"
            class="absolute bottom-10 left-0 flex w-[368px] flex-col overflow-hidden rounded-md border border-edge surface-card shadow-float"
          >
            <header class="flex h-10 shrink-0 items-center justify-between gap-2 border-b border-edge-soft px-3">
              <div class="flex min-w-0 items-center gap-2">
                <Icon path={MCP_ICON} size={14} class="shrink-0 text-ink-2" />
                <span class="text-row font-medium text-ink">MCP</span>
                <span class="text-data text-ink-3">
                  {masterEnabled() ? `${activeSourceCount()} active` : "Off globally"}
                </span>
              </div>
              <Show when={hasThreadOff() && masterEnabled()}>
                <Button variant="ghost" size="sm" disabled={busy()} onClick={() => void resetAll()}>
                  All on
                </Button>
              </Show>
            </header>

            <ScrollArea class="max-h-[340px]">
              <div class="flex flex-col gap-3 p-2">
                <Show when={servers().length > 0}>
                  <section class="flex flex-col gap-1">
                    <div class="px-2 py-1 text-label text-ink-3">Servers</div>
                    <For each={servers()} keyed={(server) => server.name}>
                      {(server) => {
                        const isSignedOut = () => signedOut(server());
                        const globalOff = () => Boolean(server().off);
                        const threadOff = () => disabledServers().has(server().name);
                        const effectiveOn = () => masterEnabled() && !globalOff() && !isSignedOut() && !threadOff();
                        const disabled = () => busy() || !masterEnabled() || globalOff() || isSignedOut();
                        return (
                          <div class="flex h-8 items-center justify-between gap-2 rounded-sm px-2 hover:bg-lifted/40">
                            <div class="flex min-w-0 items-center gap-2">
                              <Icon
                                path={isSignedOut() || server().lastError ? glyphs.warn : glyphs.done}
                                size={14}
                                class={isSignedOut() || server().lastError ? "shrink-0 text-warn" : effectiveOn() ? "shrink-0 text-ink-2" : "shrink-0 text-ink-3"}
                              />
                              <span class={effectiveOn() ? "truncate text-row text-ink" : "truncate text-row text-ink-3"}>
                                {server().name}
                              </span>
                              <Show when={server().tools.total > 0}>
                                <span class="shrink-0 text-data text-ink-3">· {server().tools.on}</span>
                              </Show>
                            </div>
                            <div class="flex shrink-0 items-center gap-2">
                              <Show when={isSignedOut()}>
                                <span class="text-label text-warn">Signed out</span>
                              </Show>
                              <Show when={!isSignedOut() && globalOff()}>
                                <span class="text-label text-ink-3">Off</span>
                              </Show>
                              <Show when={!isSignedOut() && !globalOff() && threadOff()}>
                                <span class="text-label text-ink-3">Off in thread</span>
                              </Show>
                              <Show when={!isSignedOut() && !globalOff()}>
                                <Switch
                                  aria-label={`Toggle ${server().name} in this thread`}
                                  checked={!threadOff() && masterEnabled()}
                                  disabled={disabled()}
                                  onCheckedChange={(on) => void toggleSource("server", server().name, on)}
                                />
                              </Show>
                            </div>
                          </div>
                        );
                      }}
                    </For>
                  </section>
                </Show>

                <Show when={plugins().length > 0}>
                  <section class="flex flex-col gap-1">
                    <div class="px-2 py-1 text-label text-ink-3">Plugins</div>
                    <For each={plugins()} keyed={(group) => group.plugin}>
                      {(group) => {
                        const globalOff = () => group().on === 0;
                        const threadOff = () => disabledPlugins().has(group().plugin);
                        const effectiveOn = () => masterEnabled() && !globalOff() && !threadOff();
                        const disabled = () => busy() || !masterEnabled() || globalOff();
                        return (
                          <div class="flex h-8 items-center justify-between gap-2 rounded-sm px-2 hover:bg-lifted/40">
                            <div class="flex min-w-0 items-center gap-2">
                              <Icon
                                path={glyphs.plugin}
                                size={14}
                                class={effectiveOn() ? "shrink-0 text-ink-2" : "shrink-0 text-ink-3"}
                              />
                              <span class={effectiveOn() ? "truncate text-row text-ink" : "truncate text-row text-ink-3"}>
                                {group().plugin}
                              </span>
                              <span class="shrink-0 text-data text-ink-3">· {group().on}</span>
                            </div>
                            <div class="flex shrink-0 items-center gap-2">
                              <Show when={globalOff()}>
                                <span class="text-label text-ink-3">Off</span>
                              </Show>
                              <Show when={!globalOff() && threadOff()}>
                                <span class="text-label text-ink-3">Off in thread</span>
                              </Show>
                              <Show when={!globalOff()}>
                                <Switch
                                  aria-label={`Toggle ${group().plugin} in this thread`}
                                  checked={!threadOff() && masterEnabled()}
                                  disabled={disabled()}
                                  onCheckedChange={(on) => void toggleSource("plugin", group().plugin, on)}
                                />
                              </Show>
                            </div>
                          </div>
                        );
                      }}
                    </For>
                  </section>
                </Show>

                <Show when={!servers().length && !plugins().length}>
                  <p class="px-2 py-3 text-row text-ink-3">No MCP sources configured yet.</p>
                </Show>
              </div>
            </ScrollArea>

            <footer class="flex h-9 shrink-0 items-center justify-between gap-2 border-t border-edge-soft px-3">
              <span class="text-label text-ink-3">Thread overrides</span>
              <button
                type="button"
                class="text-label text-ink-2 transition-colors hover:text-ink"
                onClick={() => {
                  setOpen(false);
                  router.navigate("/mcp");
                }}
              >
                MCP settings →
              </button>
            </footer>
          </div>
        </Show>

        <button
          type="button"
          data-part="thread-mcp-trigger"
          aria-label="MCP sources for this thread"
          aria-expanded={open() ? "true" : "false"}
          onClick={() => setOpen((current) => !current)}
          class={
            open()
              ? "flex h-8 items-center gap-2 rounded-md border border-edge-strong surface-band px-3 text-ink shadow-float"
              : "flex h-8 items-center gap-2 rounded-md border border-edge surface-card px-3 text-ink-2 shadow-float transition-colors hover:text-ink"
          }
        >
          <span class="relative flex items-center">
            <Icon path={MCP_ICON} size={14} />
            <Show when={live.data()}>
              <span
                aria-label="MCP active"
                class="absolute -top-1 -right-1 h-2 w-2 rounded-full bg-added"
              />
            </Show>
          </span>
          <span class="text-data">{activeSourceCount()}</span>
        </button>
      </div>
    </div>
  );
}
