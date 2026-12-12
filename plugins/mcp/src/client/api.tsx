import { Match, Show, Switch as Choose, createSignal } from "solid-js";
import { after, view } from "@tokamaq/sdk/client";
import * as chat from "plugin:chat/client";
import * as code from "plugin:code/client";
import { Button, ScrollArea, Switch } from "@tokamaq/ui";
import { createController } from "./controller";
import { Overview } from "./overview";
import { PluginDetail } from "./plugin-detail";
import { ServerDetail } from "./server-detail";
import { ServerForm } from "./server-form";
import { Sources } from "./sources";
import { MCP_ICON, ThreadMcpFloating } from "./thread-popover";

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

export const ThreadMcp = after(chat.find("ScrollArea"), (props) => (
  <ThreadMcpFloating threadId={props.threadId} />
));

export const CodeThreadMcp = after(code.find("ScrollArea", { in: "CodeThreadStage" }), (props) => (
  <ThreadMcpFloating threadId={props.thread._id} />
));
