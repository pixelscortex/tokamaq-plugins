import { For, Show, createMemo, createSignal } from "solid-js";
import { Button, Icon } from "@tokamaq/ui";
import type { Controller } from "./controller";
import { Segments, glyphs, oauthOf, plural, signedOut } from "./shared";

/** What reaches agents, what needs the person, and the latest tool calls. */
export function Overview(props: { ctl: Controller; onReview(server: string): void }) {
  const ctl = props.ctl;
  const [only, setOnly] = createSignal<"all" | "failed">("all");
  const reach = () => ctl.reaching();
  const needs = createMemo(() => (ctl.servers() ?? []).flatMap((server) => {
    const items: { key: string; title: string; detail: string; action: string; run(): void; review?(): void }[] = [];
    const http = oauthOf(server);
    if (http && signedOut(server) && !server.off) items.push({
      key: `${server.name}:signin`, title: `${server.name} is signed out`,
      detail: "Its tools are held back from agents until you connect again.",
      action: "Connect", run: () => void ctl.actions.connect(http),
    });
    else if (server.lastError && !server.off) items.push({
      key: `${server.name}:error`, title: `${server.name} needs attention`, detail: server.lastError,
      action: "Open", run: () => ctl.setSelection({ kind: "server", name: server.name }),
    });
    if (server.tools.changed && !server.off) items.push({
      key: `${server.name}:changed`, title: `${plural(server.tools.changed, `${server.name} tool`)} changed`,
      detail: "Still on. Nothing to do unless you want to look.",
      action: "Acknowledge", run: () => void ctl.actions.acknowledge([server.name]),
      review: () => props.onReview(server.name),
    });
    return items;
  }));
  const changed = createMemo(() => (ctl.servers() ?? []).filter((server) => server.tools.changed && !server.off)
    .map((server) => server.name));
  const calls = createMemo(() => (ctl.recent.data() ?? []).filter((call) => only() === "all" || !call.ok));
  const failed = () => (ctl.recent.data() ?? []).filter((call) => !call.ok).length;

  return (
    <div class="flex flex-col gap-10">
      <section class="flex flex-col gap-2">
        <h2 class="text-read font-semibold text-ink">{plural(reach().fromServers + reach().fromPlugins, "tool")} reach agents</h2>
        <p class="max-w-[640px] text-row text-ink-2">
          {reach().fromServers} from {plural(reach().servers, "registered server")} and {reach().fromPlugins} from {plural(reach().plugins, "plugin")}.
          A new server or plugin starts with every tool on. Use its switch on the left to turn the whole source off or on in one click.
        </p>
        <Show when={ctl.mcpState.data()?.enabled === false}>
          <p class="text-row text-warn">MCP is off. Agents receive no tools until you turn it on.</p>
        </Show>
      </section>
      <Show when={needs().length}>
        <section class="flex flex-col gap-2">
          <div class="flex min-h-8 items-center justify-between gap-3">
            <h3 class="text-label text-ink-3">Needs you</h3>
            <Show when={changed().length > 1}>
              <Button variant="ghost" disabled={ctl.busy()}
                onClick={() => void ctl.actions.acknowledge(changed())}>Acknowledge all</Button>
            </Show>
          </div>
          <For each={needs()} keyed={(item) => item.key}>
            {(item) => <div class="flex min-h-12 items-center gap-3">
              <Icon path={glyphs.warn} class="text-warn" />
              <div class="min-w-0 flex-1">
                <p class="truncate text-row text-ink">{item().title}</p>
                <p class="truncate text-label font-normal text-ink-2">{item().detail}</p>
              </div>
              <Show when={item().review}>
                {(review) => <Button variant="ghost" onClick={() => review()()}>Review</Button>}
              </Show>
              <Button disabled={ctl.busy()} onClick={() => item().run()}>{item().action}</Button>
            </div>}
          </For>
        </section>
      </Show>
      <section data-part="recent-calls" class="flex flex-col gap-1">
        <div class="flex items-center justify-between">
          <h3 class="text-label text-ink-3">Recent calls</h3>
          <Segments label="Show calls" value={only()} onChange={setOnly} options={[
            { value: "all", label: "All", count: ctl.recent.data()?.length ?? 0 },
            { value: "failed", label: "Failed", count: failed() },
          ]} />
        </div>
        <Show when={calls().length === 0}>
          <p class="py-2 text-row text-ink-3">{only() === "failed" ? "No failed calls." : "No tool calls yet."}</p>
        </Show>
        <For each={calls()}>
          {(call) => {
            const [source, ...rest] = call.tool.split("__");
            return <div class="flex h-[44px] items-center gap-3">
              <Icon path={call.ok ? glyphs.done : glyphs.failed} class={call.ok ? "text-ink-3" : "text-removed"}
                label={call.ok ? "Succeeded" : "Failed"} />
              <span class="w-[240px] shrink-0 truncate text-data text-ink">{rest.length ? rest.join(".") : call.tool}</span>
              <span class="w-[120px] shrink-0 truncate text-row text-ink-2">{rest.length ? source : ""}</span>
              <Show when={call.reason} fallback={
                <span class="min-w-0 flex-1 truncate text-data text-ink-3" title="Turn">{call.turnId}</span>
              }>
                {(reason) => <span class="min-w-0 flex-1 truncate text-row text-ink-2" title={reason()}>{reason()}</span>}
              </Show>
              <time class="shrink-0 text-data text-ink-3" datetime={new Date(call.at).toISOString()}>
                {new Date(call.at).toLocaleTimeString()}
              </time>
            </div>;
          }}
        </For>
      </section>
    </div>
  );
}
