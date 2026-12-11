import { For, Show, createMemo, createSignal } from "solid-js";
import { Switch, cn } from "@tokamaq/ui";
import type { Controller, PluginGroup } from "./controller";
import { FindField, matches, plural } from "./shared";

/** A plugin's tools: a bulk switch and one switch per function or contributed tool. */
export function PluginDetail(props: { ctl: Controller; group: PluginGroup }) {
  const ctl = props.ctl;
  const [query, setQuery] = createSignal("");
  const functions = createMemo(() => props.group.functions.filter((tool) => matches(query(), tool.functionName, tool.kind)));
  const sources = createMemo(() => props.group.sources.filter((tool) => matches(query(), tool.name, tool.description)));
  const label = () => props.group.on === 0 ? "All tools off"
    : props.group.on === props.group.total ? `All ${plural(props.group.total, "tool")} on`
      : `${props.group.on} of ${plural(props.group.total, "tool")} on`;
  return (
    <div class="flex min-h-0 flex-1 flex-col gap-5">
      <header class="flex shrink-0 items-center justify-between gap-4">
        <div class="flex min-w-0 flex-col gap-1">
          <h2 class="truncate text-read font-semibold text-ink">{props.group.plugin}</h2>
          <p class="text-row text-ink-3">Plugin tools. Agents call them as you, in the turn’s thread.</p>
        </div>
        <label class="flex h-8 shrink-0 items-center gap-[10px] text-row text-ink-2">
          {label()}
          <Switch aria-label={`Turn every ${props.group.plugin} tool on or off`} checked={props.group.on > 0}
            disabled={ctl.busy()} onCheckedChange={(on) => void ctl.actions.setPlugin(props.group, on)} />
        </label>
      </header>
      <FindField class="w-[240px]" label={`Find in ${props.group.plugin} tools`}
        placeholder={`Find in ${plural(props.group.total, "tool")}`} value={query()} onInput={setQuery} />
      <div class="flex flex-col" data-part="plugin-tool-list">
        <For each={functions()} keyed={(tool) => tool.functionName}>
          {(tool) => <div class="flex h-10 shrink-0 items-center gap-3">
            <span class={cn("w-[280px] shrink-0 truncate text-data font-medium", tool().enabled ? "text-ink" : "text-ink-3")}>
              {tool().functionName}
            </span>
            <span class="w-[72px] shrink-0 text-data text-ink-3">{tool().kind}</span>
            <span class="min-w-0 flex-1 truncate text-row text-ink-2">
              {tool().crossThread ? "Can see other threads" : ""}
            </span>
            <Switch aria-label={`Allow ${tool().functionName}`} checked={tool().enabled} disabled={ctl.busy()}
              onCheckedChange={(on) => void ctl.actions.setFunction(tool(), on)} />
          </div>}
        </For>
        <For each={sources()} keyed={(tool) => tool.name}>
          {(tool) => <div class="flex h-10 shrink-0 items-center gap-3">
            <span class={cn("w-[280px] shrink-0 truncate text-data font-medium", tool().enabled ? "text-ink" : "text-ink-3")}>
              {tool().name}
            </span>
            <span class="w-[72px] shrink-0 text-data text-ink-3">tool</span>
            <span class="min-w-0 flex-1 truncate text-row text-ink-2">{tool().description}</span>
            <Switch aria-label={`Allow ${tool().name}`} checked={tool().enabled} disabled={ctl.busy()}
              onCheckedChange={(on) => void ctl.actions.setSource(tool(), on)} />
          </div>}
        </For>
        <Show when={!functions().length && !sources().length}>
          <p class="py-2 text-row text-ink-3">No matching tools.</p>
        </Show>
      </div>
    </div>
  );
}
