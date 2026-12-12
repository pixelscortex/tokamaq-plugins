import { isFailure } from "@tokamaq/sdk";
import { useClient, view } from "@tokamaq/sdk/client";
import { Button, Icon, Menu, ScrollArea } from "@tokamaq/ui";
import { createSignal, For, Show } from "solid-js";
import { agents, api, notice, refreshAgents, type AgentEntry } from "../lib/agents";
import { agentIcon, expandIcon } from "../lib/icons";
import { windowAction } from "../lib/window-actions";
import { signInOf, signOutManaged, startManagedSignIn, switchClient } from "../lib/managed";
import { AgentMark } from "./agent-mark";
import { ManagedSignInRow } from "./agent-picker";

type Status = { version: string; available: string; missing: boolean; checked: boolean };

export const Agents = view({ route: "/", title: "AI", icon: agentIcon }, () => {
  const client = useClient();
  const [busy, setBusy] = createSignal("");
  const [downloads, setDownloads] = createSignal<ReadonlySet<string>>(new Set());
  const locked = (id: string) => Boolean(busy()) || downloads().has(id);
  const [errors, setErrors] = createSignal<Record<string, string>>({});
  const [releases, setReleases] = createSignal<Record<string, Status>>({});
  const [loaded, setLoaded] = createSignal(false);

  async function inspect(id: string, check: boolean, install?: string) {
    try {
      const result = await windowAction(client, api.updates.release, {
        agentId: id, check, ...(install && { install }),
      });
      if (isFailure(result)) throw new Error(result.kind);
      if (result) setReleases((all) => ({ ...all, [id]: { ...result, checked: check } }));
    } catch {
      setErrors((all) => ({ ...all, [id]: install
        ? "Installation failed. Check your connection and free space, then try again."
        : "Could not check this version. Try again." }));
    }
  }

  async function refresh(check = false) {
    if (busy() || downloads().size) return;
    setBusy("check");
    setErrors({});
    try {
      const list = await windowAction(client, api.agents.list, {});
      if (isFailure(list)) throw new Error(list.kind);
      agents.set(list);
      await Promise.all(list.filter((a) => a.info.client === "managed").map((a) => inspect(a.id, check)));
    } catch {
      setErrors({ page: "Could not reach this machine. Reconnect and try again." });
    } finally {
      setLoaded(true);
      setBusy("");
    }
  }

  async function change(agent: AgentEntry, operation: "install" | "switch" | "logout") {
    const id = agent.id;
    if (locked(id)) return;
    if (operation === "install") setDownloads((ids) => new Set(ids).add(id));
    else setBusy(id);
    setErrors((all) => ({ ...all, [id]: "" }));
    try {
      if (operation === "install") {
        const status = releases()[id];
        await inspect(id, status.checked, status.available);
        await refreshAgents(client);
      } else {
        notice.set(undefined);
        const done = () => {};
        if (operation === "logout") await signOutManaged(client, id, done);
        else await switchClient(client, id, agent.info.client === "managed" ? "own" : "managed", done);
        const message = notice();
        if (message) setErrors((all) => ({ ...all, [id]: message }));
        else if (agents().find((a) => a.id === id)?.info.client === "managed") await inspect(id, false);
      }
    } finally {
      if (operation === "install") {
        setDownloads((ids) => {
          const next = new Set(ids);
          next.delete(id);
          return next;
        });
      } else setBusy("");
    }
  }

  void refresh();
  return (
    <div class="flex min-h-0 min-w-0 flex-1 flex-col">
      <ScrollArea class="min-h-0 flex-1">
        <div class="mx-auto flex w-full max-w-[840px] flex-col gap-4 px-6 py-6">
          <div class="flex flex-wrap items-center justify-between gap-3">
            <h2 class="text-row font-medium text-ink">Agents on this machine</h2>
            <Button size="sm" variant="outline" disabled={Boolean(busy()) || downloads().size > 0} onClick={() => void refresh(true)}>
              {busy() === "check" ? "Checking…" : "Check for updates"}
            </Button>
          </div>
          <Show when={errors().page}><p role="alert" class="text-row text-ink">{errors().page}</p></Show>
          <Show when={loaded() && !agents().length && !errors().page}>
            <p class="text-row text-ink-2">No agents found. Install an agent plugin in Settings → Plugins.</p>
          </Show>
          <div class="flex flex-col">
            <For each={agents()}>
              {(agent) => {
                const info = agent.info;
                const managed = info.client === "managed";
                const status = () => managed ? releases()[agent.id] : undefined;
                return (
                  <section aria-label={agent.name} class="min-w-0 border-t border-edge">
                    <div class="flex min-h-12 flex-wrap items-center gap-2 py-2 text-row text-ink">
                      <div class="flex w-[152px] items-center gap-2">
                        <AgentMark agentId={agent.id} size={16} />
                        <h3 class="font-medium">{agent.name}</h3>
                      </div>
                      <div class="w-[132px]">
                        <Show when={info.client} fallback={<span class="text-ink-2">My own setup</span>}>
                          <Menu.Root onAction={(action) => void change(agent, action === "logout" ? "logout" : "switch")}>
                            <Menu.Trigger variant="ghost" size="sm" disabled={locked(agent.id)}>
                              <span class="inline-flex w-[96px] items-center justify-between">
                                {managed ? "Managed" : "My own setup"}
                                <Icon path={expandIcon} size={12} />
                              </span>
                            </Menu.Trigger>
                            <Menu.Content>
                              <Menu.Item value="switch">{managed ? "Use my own setup" : "Use managed"}</Menu.Item>
                              <Show when={managed && info.signedIn}><Menu.Item value="logout">Sign out</Menu.Item></Show>
                            </Menu.Content>
                          </Menu.Root>
                        </Show>
                      </div>
                      <div class="flex min-w-0 flex-1 flex-wrap items-center gap-2 text-label text-ink-2" aria-live="polite">
                        <Show when={status()}>{(s) => (
                          <span class={s().missing ? "" : "text-data"}>{s().missing ? "Not installed" : "v" + s().version}</span>
                        )}</Show>
                        <Show when={!status()?.missing}>
                          <span>{info.updateRequired ?? info.problem?.message ?? (!info.installed ? "Not installed" : info.signedIn ? "Signed in" : "Signed out")}</span>
                        </Show>
                      </div>
                      <Show when={status()}>{(s) => (
                        <Show when={s().missing || s().available !== s().version}
                          fallback={<Show when={s().checked}><span class="text-label text-ink-2">Up to date</span></Show>}>
                          <Button size="sm" variant="outline" disabled={locked(agent.id)} onClick={() => void change(agent, "install")}>
                            {downloads().has(agent.id) ? (s().missing ? "Installing…" : "Updating…") : (s().missing ? "Install " : "Update to ") + s().available}
                          </Button>
                        </Show>
                      )}</Show>
                      <Show when={managed && status()?.missing === false && info.installed && !info.signedIn && !info.problem && !info.updateRequired && !signInOf(agent.id) && !locked(agent.id)}>
                        <Button size="sm" variant="quiet" onClick={() => startManagedSignIn(client, agent.id, info.signIn || undefined, () => void refresh())}>Sign in</Button>
                      </Show>
                    </div>
                    <Show when={managed && !info.signedIn && signInOf(agent.id)}>
                      <ManagedSignInRow client={client} agent={agent} onSignedIn={() => void refresh()} />
                    </Show>
                    <Show when={errors()[agent.id]}><p role="alert" class="text-row text-ink">{errors()[agent.id]}</p></Show>
                  </section>
                );
              }}
            </For>
          </div>
          <p class="text-label text-ink-3">Updates apply to managed copies on this machine. Switching setups starts a new CLI session.</p>
        </div>
      </ScrollArea>
    </div>
  );
});
