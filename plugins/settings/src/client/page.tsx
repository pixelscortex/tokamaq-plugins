import { For, Show, createMemo, createSignal, onCleanup } from "solid-js";
import type { JSX } from "@solidjs/web";
import { isFailure } from "@tokamaq/sdk";
import { useClient, usePageTitle, useQuery, view } from "@tokamaq/sdk/client";
import { useRouter } from "@tokamaq/runtime/router";
import { Button } from "@tokamaq/ui";
import { api } from "../server/_generated/api";
import type { Field, Section, Value } from "../contracts";
import { FieldRow } from "./field";

// Remix Icon 4.9.1 equalizer-line (Apache-2.0).
const ICON =
  "M6.17 18C6.58 16.83 7.69 16 9 16C10.31 16 11.42 16.83 11.83 18H22V20H11.83C11.42 21.17 10.31 22 9 22C7.69 22 6.58 21.17 6.17 20H2V18H6.17ZM12.17 11C12.58 9.83 13.69 9 15 9C16.31 9 17.42 9.83 17.83 11H22V13H17.83C17.42 14.17 16.31 15 15 15C13.69 15 12.58 14.17 12.17 13H2V11H12.17ZM6.17 4C6.58 2.83 7.69 2 9 2C10.31 2 11.42 2.83 11.83 4H22V6H11.83C11.42 7.17 10.31 8 9 8C7.69 8 6.58 7.17 6.17 6H2V4H6.17Z";

type Listed = Pick<Section, "id" | "name" | "fields">;

/** Every loaded plugin's declared settings, drawn the same way. `?plugin=code` shows one plugin's. */
export const PluginSettings = view({ route: "/", title: "Plugin settings", icon: ICON, placement: "settings" }, () => {
  const client = useClient();
  const [sections, setSections] = createSignal<readonly Listed[] | undefined>(undefined, { ownedWrite: true });
  const [problem, setProblem] = createSignal<string | undefined>(undefined, { ownedWrite: true });
  const router = useRouter();
  const only = createMemo<string | undefined>((before) => {
    const { pathname, search } = router.location();
    return pathname === "/p/settings" ? new URLSearchParams(search).get("plugin") ?? undefined : before;
  });
  const shown = () => sections()?.filter((section) => !only() || section.id === only());
  usePageTitle(() => only() && shown()?.[0] ? `${shown()![0]!.name} settings` : undefined);
  let active = true;
  async function load() {
    try {
      const found = await client.action(api.sections.list, {});
      if (!active) return;
      if (isFailure(found)) return void setProblem("Plugin settings need the Tokamaq desktop app.");
      setSections(found as readonly Listed[]);
      setProblem(undefined);
    } catch (cause) {
      if (active) setProblem(cause instanceof Error ? cause.message : "Could not read the settings.");
    }
  }
  void load();
  // A plugin loaded meanwhile shows its settings when the person comes back.
  const refresh = () => void load();
  window.addEventListener("focus", refresh);
  onCleanup(() => { active = false; window.removeEventListener("focus", refresh); });

  return (
    <div class="h-full overflow-y-auto">
      <div class="mx-auto flex w-full max-w-settings flex-col gap-10 px-6 py-12">
        <Show when={problem()}>{(message) => <p role="alert" class="text-row text-ink-2">{message()}</p>}</Show>
        <Show when={shown()?.length === 0}>
          <p class="text-row text-ink-2">{only() ? "This plugin has no settings." : "No loaded plugin has settings."}</p>
        </Show>
        <For each={shown() ?? []} keyed={(section) => section.id}>
          {(section) => <SectionFields section={section()} />}
        </For>
        <Show when={only()}>
          <div><Button variant="ghost" class="-ms-3" onClick={() => router.navigate("/p/settings")}>All plugin settings</Button></div>
        </Show>
      </div>
    </div>
  );
});

function SectionFields(props: { readonly section: Listed }): JSX.Element {
  const client = useClient();
  const args = () => ({ plugin: props.section.id });
  const computer = useQuery(api.computer.values, args);
  const shared = useQuery(api.shared.values, args);
  const valueOf = (field: Field): Value | undefined =>
    (field.scope === "computer" ? computer() : shared()?.[field.scope])?.[field.key];

  async function save(field: Field, value: Value | undefined): Promise<string | undefined> {
    try {
      const saved = await client.action(api.sections.save, { ...args(), key: field.key, ...(value !== undefined && { value }) });
      return isFailure(saved) ? "The Runner couldn’t save this setting." : undefined;
    } catch (cause) {
      return cause instanceof Error ? cause.message : "Could not save this setting.";
    }
  }

  return (
    <section aria-label={props.section.name} class="flex flex-col gap-3">
      <h2 class="text-read font-semibold text-ink">{props.section.name}</h2>
      <For each={props.section.fields} keyed={(field) => field.key}>
        {(field) => <FieldRow field={field()} value={valueOf(field())} onSave={(value) => save(field(), value)} />}
      </For>
    </section>
  );
}
