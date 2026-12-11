import { Match, Show, Switch as Choose, createSignal } from "solid-js";
import { view } from "@tokamaq/sdk/client";
import { Button, ScrollArea, Switch } from "@tokamaq/ui";
import { createController } from "./controller";
import { Overview } from "./overview";
import { PluginDetail } from "./plugin-detail";
import { ServerDetail } from "./server-detail";
import { ServerForm } from "./server-form";
import { Sources } from "./sources";

const MCP_ICON =
  "M15.688 2.343a2.588 2.588 0 00-3.61 0l-9.626 9.44a.863.863 0 01-1.203 0 .823.823 0 010-1.18l9.626-9.44a4.313 4.313 0 016.016 0 4.116 4.116 0 011.204 3.54 4.3 4.3 0 013.609 1.18l.05.05a4.115 4.115 0 010 5.9l-8.706 8.537a.274.274 0 000 .393l1.788 1.754a.823.823 0 010 1.18.863.863 0 01-1.203 0l-1.788-1.753a1.92 1.92 0 010-2.754l8.706-8.538a2.47 2.47 0 000-3.54l-.05-.049a2.588 2.588 0 00-3.607-.003l-7.172 7.034-.002.002-.098.097a.863.863 0 01-1.204 0 .823.823 0 010-1.18l7.273-7.133a2.47 2.47 0 00-.003-3.537z M14.485 4.703a.823.823 0 000-1.18.863.863 0 00-1.204 0l-7.119 6.982a4.115 4.115 0 000 5.9 4.314 4.314 0 006.016 0l7.12-6.982a.823.823 0 000-1.18.863.863 0 00-1.204 0l-7.119 6.982a2.588 2.588 0 01-3.61 0 2.47 2.47 0 010-3.54l7.12-6.982z";

/**
 * MCP settings: a header with the master switch and Add server, the sources column on the
 * left (registered servers and plugin tools, each with a one-click switch), and a detail
 * card on the right for the overview, a server's tools, a plugin's tools or the server form.
 */
export const Settings = view({ route: "/", title: "MCP", icon: MCP_ICON }, () => {
  const ctl = createController();
  const [reviewing, setReviewing] = createSignal<string>();
  const selectedServer = () => {
    const current = ctl.selection();
    return current.kind === "server" ? ctl.servers()?.find((server) => server.name === current.name) : undefined;
  };
  const selectedGroup = () => {
    const current = ctl.selection();
    return current.kind === "plugin" ? ctl.groups().find((group) => group.plugin === current.plugin) : undefined;
  };
  const form = () => {
    const current = ctl.selection();
    return current.kind === "form" ? current : undefined;
  };
  const enabled = () => ctl.mcpState.data()?.enabled ?? true;

  return (
    <main data-part="mcp-settings" class="flex min-h-0 flex-1 flex-col">
      <header class="flex h-12 shrink-0 items-center justify-between gap-4 ps-4 pe-2">
        <div class="flex min-w-0 items-center gap-3">
          <h1 class="shrink-0 text-row font-medium text-ink">MCP</h1>
          <p class="truncate text-row text-ink-3">Tools start on. Agents receive every tool you leave on when a turn starts.</p>
        </div>
        <div class="flex shrink-0 items-center gap-4">
          <label class="flex h-8 items-center gap-2 text-row text-ink-2">
            {enabled() ? "On" : "Off"}
            <Switch aria-label="Enable MCP" checked={enabled()} disabled={ctl.busy()}
              onCheckedChange={(on) => void ctl.actions.setMcp(on)} />
          </label>
          <Button variant="primary" disabled={ctl.busy() || Boolean(form())}
            onClick={() => ctl.setSelection({ kind: "form", server: "new" })}>Add server</Button>
        </div>
      </header>
      <div class="flex min-h-0 flex-1">
        <Sources ctl={ctl} />
        <div class="flex min-w-0 flex-1 flex-col pe-2 pb-2">
          <ScrollArea class="min-h-0 flex-1 rounded-sm surface-tray">
            <div class="flex min-h-full flex-col gap-5 px-8 pt-6 pb-8">
              <Show when={ctl.error()}>
                {(message) => <p role="alert" class="text-row text-removed">{message()}</p>}
              </Show>
              <Choose fallback={<Overview ctl={ctl} onReview={(name) => {
                setReviewing(name);
                ctl.setSelection({ kind: "server", name });
              }} />}>
                <Match when={form()}>
                  {(current) => <ServerForm server={current().server} busy={ctl.busy()}
                    cancel={() => ctl.setSelection(current().server === "new" ? { kind: "overview" }
                      : { kind: "server", name: (current().server as { name: string }).name })}
                    save={(args) => void ctl.actions.saveServer(args)} />}
                </Match>
                <Match when={selectedServer()?.name}>
                  {/* Keyed by name so a refreshed server keeps its filter and open row. */}
                  <Show when={selectedServer()?.name} keyed>
                    {(name) => <ServerDetail ctl={ctl} server={selectedServer()!}
                      filter={reviewing() === name ? "changed" : undefined} />}
                  </Show>
                </Match>
                <Match when={selectedGroup()?.plugin}>
                  <Show when={selectedGroup()?.plugin} keyed>
                    {(_plugin) => <PluginDetail ctl={ctl} group={selectedGroup()!} />}
                  </Show>
                </Match>
              </Choose>
            </div>
          </ScrollArea>
        </div>
      </div>
    </main>
  );
});
