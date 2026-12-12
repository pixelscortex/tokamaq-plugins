import { For, Show, createEffect, createSignal } from "solid-js";
import type { JSX } from "@solidjs/web";
import type { TokamaqClient } from "@tokamaq/sdk";
import { auth } from "@tokamaq/sdk/client";
import { Button, Icon, Input, Menu } from "@tokamaq/ui";
import type { ClientChoice } from "../../contracts";
import { modelLabel, type AgentEntry } from "../lib/agents";
import { ACCESS_LABEL, label, type Access, type Change, type Resolved } from "../lib/choices";
import { computerIcon, expandIcon, searchIcon } from "../lib/icons";
import { clearSignIn, signInOf, signOutManaged, startManagedSignIn, submitManagedSignIn, switchClient } from "../lib/managed";
import { AgentMark } from "./agent-mark";
import { AccessIcon, EffortMeter, ModeIcon } from "./picker-icons";

/**
 * The agent picker (Paper artboard "6 · Thread · picker open", restyled by "Flow ·
 * Contrast + agent picker (proposal)"): one popover above the composer. A search field on
 * top filters the agents and models; the columns under it choose the agent and model, then
 * that model's effort; the bar under them holds speed, mode, access level and the computer
 * the turn runs on. Every choice is a radio item, so the popover stays open while several
 * change; each one is stored as it is picked.
 *
 * The chip (`PickerChip`) and the column area (`PickerColumns`) are one element each, so
 * another plugin can add a column or a piece of the chip by naming them. What the picker
 * offers comes from the catalog for this composer. A stored choice the agent
 * no longer offers already reads as its first offered one (`offered` in
 * `shared/offered.ts`), here and in the turn alike.
 */
export function AgentPicker(props: {
  client: TokamaqClient;
  current: Resolved;
  threadId: string | undefined;
  agents: readonly AgentEntry[];
  notOffered: boolean;
  refreshCatalog: (check?: boolean) => void;
  resetCatalog: () => void;
  /** What the popover sits above: the whole composer, as drawn, rather than the chip alone. */
  anchor: () => HTMLElement | undefined;
  /** Why the agent cannot answer now: only the agent and model column shows then. */
  missing: string | undefined;
  /** Opening asks every agent for its `info` again, so a fresh install or sign-in shows. */
  onOpen: (open: boolean) => void;
  change: (next: Change) => void;
}): JSX.Element {
  const [query, setQuery] = createSignal("");
  let search: HTMLInputElement | undefined;
  let models: HTMLElement | undefined;
  // The menu puts focus on its card or first item as it opens; the first focus after
  // opening moves on to the search, so typing goes straight to it.
  let justOpened = false;
  const opened = (open: boolean) => {
    setQuery("");
    justOpened = open;
    props.onOpen(open);
  };
  const toSearch = (event: FocusEvent) => {
    if (!justOpened) return;
    justOpened = false;
    if (event.target !== search) search?.focus({ preventScroll: true });
  };
  return (
    <Menu.Root onOpenChange={opened}>
      <PickerChip
        current={props.current}
        missing={props.missing}
        threadId={props.threadId}
        refreshCatalog={props.refreshCatalog}
        resetCatalog={props.resetCatalog}
      />
      <Menu.Content
        side="top"
        align="start"
        sideOffset={8}
        anchor={props.anchor() ?? null}
        onFocusIn={toSearch}
      >
        {/* Held to the popover's height, so a long model list scrolls inside the columns and
            the settings bar under them stays in view. */}
        <div class="flex min-h-0 flex-col gap-1">
          <PickerSearch
            ref={(element) => (search = element)}
            value={query()}
            onInput={setQuery}
            first={() => models?.querySelector<HTMLElement>("[role=menuitemradio]") ?? undefined}
          />
          <PickerColumns
            ref={(element) => (models = element)}
            query={query()}
            current={props.current}
            missing={props.missing}
            change={props.change}
            agents={props.agents}
            notOffered={props.notOffered}
            threadId={props.threadId}
          />
          <Show when={props.current.agent.info.client && !props.notOffered}>
            <ClientSection
              client={props.client}
              agent={props.current.agent}
              onUpdated={() => props.refreshCatalog(false)}
            />
          </Show>
          <Show when={props.missing === undefined}>
            <PickerSettings current={props.current} change={props.change} />
          </Show>
        </div>
      </Menu.Content>
    </Menu.Root>
  );
}

/**
 * The search on top of the popover: borderless, a search mark and a hairline under it.
 * Typed keys stay in the field (the menu would read them as typeahead); ↑, Tab and Escape
 * still reach the menu. ↓ moves to the first model left after the filter, and Enter picks it.
 */
function PickerSearch(props: {
  ref: (element: HTMLInputElement) => void;
  value: string;
  onInput: (value: string) => void;
  first: () => HTMLElement | undefined;
}): JSX.Element {
  const passed = new Set(["ArrowUp", "Tab", "Escape"]);
  return (
    <div class="flex shrink-0 flex-col gap-1">
      <label class="flex h-8 items-center gap-2 px-2 text-ink-3">
        <Icon path={searchIcon} size={14} />
        <input
          ref={props.ref}
          type="text"
          autocomplete="off"
          spellcheck={false}
          aria-label="Search models"
          placeholder="Search models"
          value={props.value}
          onInput={(event) => props.onInput(event.currentTarget.value)}
          onKeyDown={(event) => {
            if (passed.has(event.key)) return;
            event.stopPropagation();
            if (event.key === "ArrowDown") {
              // Straight to the first row, whatever the menu highlighted as it opened; the
              // menu reads its next move from the focused row.
              event.preventDefault();
              props.first()?.focus({ preventScroll: true });
            } else if (event.key === "Enter") {
              event.preventDefault();
              props.first()?.click();
            }
          }}
          class="min-w-0 flex-1 bg-transparent text-row text-ink outline-none placeholder:text-ink-3 focus-visible:outline-none"
        />
      </label>
      <div class="h-px shrink-0 bg-edge" />
    </div>
  );
}

/**
 * The closed picker: the agent's mark, the model, the effort meter and its level
 * ("✳ Opus 5.5 ▂▄▆ High ⇅").
 * Without a model to show (a missing agent, or one that offers none) it names the agent.
 * Screen readers (and tests) read "Agent: <name> · <model> · <effort>".
 */
function PickerChip(props: {
  current: Resolved;
  missing: string | undefined;
  threadId: string | undefined;
  /** `false` refreshes quietly, without the "Checking agents…" hold; chip extras use it on a selection change. */
  refreshCatalog: (check?: boolean) => void;
  resetCatalog: () => void;
}): JSX.Element {
  const model = () =>
    props.missing === undefined ? modelLabel(props.current.agent.name, props.current.model?.name) : undefined;
  const parts = () => {
    const shown = model();
    const effort = props.current.effort;
    return shown === undefined ? [] : effort === undefined ? [shown] : [shown, label(effort)];
  };
  // One text for screen readers (and tests); the drawn parts are hidden from them.
  const spoken = () => `Agent: ${[props.current.agent.name, ...parts()].join(" · ")}`;
  return (
    // The standard ghost trigger: its size owns height, padding and text, and it fills while
    // open. No start padding of its own, so its edge sits on the composer box's edge above.
    <Menu.Trigger variant="ghost" class="rounded-inner" lead={<AgentMark agentId={props.current.agent.id} />}>
      <span class="sr-only">{spoken()}</span>
      <span aria-hidden="true" class="inline-flex items-center gap-2">
        <Show when={model()} fallback={props.current.agent.name}>
          {(shown) => (
            <>
              <span>{shown()}</span>
              <Show when={props.current.effort}>
                {(effort) => (
                  <span class="inline-flex items-center gap-1">
                    <EffortMeter
                      effort={effort()}
                      efforts={props.current.model?.efforts ?? []}
                    />
                    <span>{label(effort())}</span>
                  </span>
                )}
              </Show>
            </>
          )}
        </Show>
      </span>
      <span data-part="chipExtras" class="contents" />
      {/* Inside the text line, as an inline box, so it centres on the trimmed text. */}
      <Icon path={expandIcon} size={12} class="ms-2 inline-block align-middle" />
    </Menu.Trigger>
  );
}

/** One agent's model in the agent and model column: both ids, so picking it can switch agent. */
const modelKey = (agentId: string, modelId?: string) => JSON.stringify([agentId, modelId ?? null]);

/**
 * The popover's columns, side by side: the agents and their models, then "Effort" when the
 * model offers levels. Each column is a radio group; the effort column follows the model
 * picked in the first. The search keeps an agent whose name matches whole, and otherwise
 * only its models that match.
 */
function PickerColumns(props: {
  ref: (element: HTMLElement) => void;
  query: string;
  current: Resolved;
  threadId: string | undefined;
  agents: readonly AgentEntry[];
  notOffered: boolean;
  missing: string | undefined;
  change: (next: Change) => void;
}): JSX.Element {
  const efforts = () => (props.missing === undefined ? (props.current.model?.efforts ?? []) : []);
  const shown = () => {
    const query = props.query.trim().toLowerCase();
    if (!query) return props.agents.map((agent) => ({ agent, models: agent.info.models }));
    const hit = (text: string | undefined) => text?.toLowerCase().includes(query) ?? false;
    return props.agents.flatMap((agent) => {
      if (hit(agent.name)) return [{ agent, models: agent.info.models }];
      const models = agent.info.models.filter(
        (model) => hit(model.name) || hit(model.id) || hit(modelLabel(agent.name, model.name)),
      );
      return models.length > 0 ? [{ agent, models }] : [];
    });
  };
  const pickModel = (key: string) => {
    const [agentId, modelId] = JSON.parse(key) as [string, string | null];
    const agent = props.agents.find((entry) => entry.id === agentId);
    if (!agent) return;
    // The same agent keeps the thread's other choices; another agent brings this device's
    // last picks for it, with the model just picked.
    if (agent.id === props.current.agent.id && modelId !== null && props.missing === undefined)
      props.change({ model: modelId });
    else props.change({ agent, ...(modelId !== null && { model: modelId }) });
  };
  return (
    <div class="flex min-h-0 shrink gap-1 overflow-y-auto overscroll-contain">
      <Menu.RadioGroup
        ref={props.ref}
        name="Agent and model"
        aria-label="Agent and model"
        value={modelKey(props.current.agent.id, props.current.model?.id)}
        onValueChange={pickModel}
        class="flex min-w-models flex-1 flex-col"
      >
        <Show when={props.notOffered && !props.query.trim()}>
          <ColumnTitle>
            <AgentMark agentId={props.current.agent.id} />
            <span>{props.current.agent.name} · Not available</span>
          </ColumnTitle>
        </Show>
        <For
          each={shown()}
          fallback={<p class="px-2 py-2 text-label font-normal text-ink-3">No models match.</p>}
        >
          {(entry) => <AgentModels agent={entry.agent} models={entry.models} />}
        </For>
      </Menu.RadioGroup>
      <Show when={efforts().length > 0}>
        <Menu.RadioGroup
          name="Effort"
          aria-label="Effort"
          value={props.current.effort ?? null}
          onValueChange={(effort) => props.change({ effort })}
          class="flex w-effort shrink-0 flex-col"
        >
          <ColumnTitle>Effort</ColumnTitle>
          <For each={efforts()}>
            {(effort) => (
              <Menu.RadioItem value={effort} class="text-ink-2 data-checked:font-medium data-checked:text-ink">
                <EffortMeter effort={effort} efforts={efforts()} />
                <span class="text-ink">{label(effort)}</span>
              </Menu.RadioItem>
            )}
          </For>
        </Menu.RadioGroup>
      </Show>
      <div data-part="extraColumns" class="contents" />
    </div>
  );
}

/**
 * A column's or an agent's title: 28 tall, quiet label text.
 * Plain text, not a group label: one radio group holds every agent's models, and its
 * name comes from `aria-label`.
 */
function ColumnTitle(props: { children: JSX.Element }): JSX.Element {
  return (
    <div class="flex h-7 shrink-0 items-center gap-2 px-2 text-label text-ink-3 select-none">
      {props.children}
    </div>
  );
}

/**
 * One agent in the agent and model column: its mark and name over its models, each model
 * indented past the mark, with how it is set up on this device ("Managed", "My own setup")
 * quiet on the right. An agent that offers no model (signed out, not installed) is picked
 * by its name instead, so it can still be chosen and its line read.
 */
function AgentModels(props: {
  agent: AgentEntry;
  models: AgentEntry["info"]["models"];
}): JSX.Element {
  return (
    // Named by the agent, so two agents' models of the same name stay apart.
    <div role="group" aria-label={props.agent.name} class="flex flex-col">
      <Show
        when={props.models.length > 0}
        fallback={
          <Menu.RadioItem value={modelKey(props.agent.id)}>
            <AgentMark agentId={props.agent.id} class="text-ink-3" />
            <span class="text-label font-medium text-ink-2">{props.agent.name}</span>
            <SetupWord agent={props.agent} />
          </Menu.RadioItem>
        }
      >
        <ColumnTitle>
          <AgentMark agentId={props.agent.id} class="text-ink-2" />
          <span class="flex-1 font-medium text-ink-2">{props.agent.name}</span>
          <SetupWord agent={props.agent} />
        </ColumnTitle>
        <For each={props.models}>
          {(model) => (
            <Menu.RadioItem value={modelKey(props.agent.id, model.id)}>
              {/* The mark's empty lane: models line up under the agent's name. */}
              <span class="size-mark shrink-0" />
              {modelLabel(props.agent.name, model.name) ?? model.name}
            </Menu.RadioItem>
          )}
        </For>
      </Show>
    </div>
  );
}

/** How an agent is set up on this device, as a quiet word; nothing when it has no choice. */
function SetupWord(props: { agent: AgentEntry }): JSX.Element {
  return (
    <Show when={props.agent.info.client}>
      {(client) => (
        <span class="text-label font-normal text-ink-3">{client() === "managed" ? "Managed" : "My own setup"}</span>
      )}
    </Show>
  );
}

const CLIENT_OPTIONS: readonly { id: ClientChoice; label: string }[] = [
  { id: "managed", label: "Managed by Tokamaq" },
  { id: "own", label: "My own setup" },
];

/**
 * Per-agent device setup ("Managed by Tokamaq" or "My own setup") and, when a
 * managed agent is signed out, its vendor sign-in row.
 */
function ClientSection(props: {
  client: TokamaqClient;
  agent: AgentEntry;
  onUpdated: () => void;
}): JSX.Element {
  createEffect(
    () => [props.agent.id, props.agent.info.signedIn] as const,
    ([id, signedIn]) => {
      if (signedIn) clearSignIn(id);
    },
  );
  const needsSignIn = () =>
    props.agent.info.client === "managed" &&
    props.agent.info.installed &&
    !props.agent.info.signedIn &&
    !props.agent.info.updateRequired &&
    !props.agent.info.problem;
  const [signingOut, setSigningOut] = createSignal(false);
  const canSignOut = () =>
    props.agent.info.client === "managed" &&
    props.agent.info.installed &&
    props.agent.info.signedIn;
  const doSignOut = async () => {
    if (signingOut()) return;
    setSigningOut(true);
    try {
      await signOutManaged(props.client, props.agent.id, props.onUpdated);
    } finally {
      setSigningOut(false);
    }
  };
  return (
    <div class="flex shrink-0 flex-col gap-1 rounded-sm bg-tray p-1">
      <div class="flex items-center gap-2">
        <Choice
          name={`${props.agent.name} setup`}
          title="Setup"
          options={CLIENT_OPTIONS}
          value={props.agent.info.client!}
          onPick={(next) =>
            void switchClient(props.client, props.agent.id, next as ClientChoice, props.onUpdated)
          }
        />
        <Show when={canSignOut()}>
          <span class="flex-1" />
          <Button size="sm" variant="quiet" disabled={signingOut()} onClick={() => void doSignOut()}>
            {signingOut() ? "Signing out…" : "Sign out"}
          </Button>
        </Show>
      </div>
      <p class="px-2 pb-1 text-label text-ink-3">
        Switching between managed and your own setup starts a fresh CLI session.
      </p>
      <Show when={needsSignIn()}>
        <ManagedSignInRow client={props.client} agent={props.agent} onSignedIn={props.onUpdated} />
      </Show>
    </div>
  );
}

export function ManagedSignInRow(props: {
  client: TokamaqClient;
  agent: AgentEntry;
  onSignedIn: () => void;
}): JSX.Element {
  const [pasted, setPasted] = createSignal("");
  const [submitting, setSubmitting] = createSignal(false);
  const progress = () => signInOf(props.agent.id);
  const start = () => {
    setPasted("");
    startManagedSignIn(
      props.client,
      props.agent.id,
      props.agent.info.signIn || undefined,
      props.onSignedIn,
    );
  };
  const submitPaste = async (event: SubmitEvent) => {
    event.preventDefault();
    const value = pasted().trim();
    if (!value || submitting()) return;
    setSubmitting(true);
    try {
      await submitManagedSignIn(props.client, props.agent.id, value);
    } finally {
      setSubmitting(false);
    }
  };
  const command = () => {
    const state = progress();
    return state?.command || props.agent.info.signIn || undefined;
  };
  const signingIn = () => {
    const s = progress();
    return s?.phase === "signingIn" ? s : undefined;
  };
  const terminal = () => {
    const s = progress();
    return s?.phase === "terminal" ? s : undefined;
  };
  const failed = () => {
    const s = progress();
    return s?.phase === "error" ? s : undefined;
  };
  return (
    <div class="flex min-w-0 flex-col gap-2 border-t border-edge px-2 py-2">
      <Show
        when={progress()}
        fallback={
          <div class="flex items-center gap-2">
            <span class="text-label text-ink-2">Sign in to managed {props.agent.name} to use it here.</span>
            <span class="flex-1" />
            <Show when={props.agent.info.signIn}>
              {(cmd) => <CopyButton label="Copy command" text={cmd()} />}
            </Show>
            <Button size="sm" variant="outline" onClick={start}>
              Sign in
            </Button>
          </div>
        }
      >
        <Show when={signingIn()}>
          {(current) => (
            <Show
              when={current().paste && current().url}
              fallback={
                <div class="flex flex-wrap items-center gap-2">
                  <span class="text-label text-ink-2">
                    <Show
                      when={current().url && current().code}
                      fallback={
                        <Show
                          when={current().url}
                          fallback={
                            command()
                              ? "Finish sign-in in your browser, or copy the command to sign in from a terminal."
                              : `Preparing ${props.agent.name}. The first download may take a few minutes; sign-in will open if needed.`
                          }
                        >
                          {(url) => (
                            <>
                              Finish sign-in at{" "}
                              <a href={url()} target="_blank" rel="noreferrer" class="text-ink underline">
                                {url()}
                              </a>
                            </>
                          )}
                        </Show>
                      }
                    >
                      Open{" "}
                      <a href={current().url} target="_blank" rel="noreferrer" class="text-ink underline">
                        {current().url}
                      </a>{" "}
                      and enter code <code class="text-data text-ink select-all">{current().code}</code>
                    </Show>
                  </span>
                  <span class="flex-1" />
                  <Show when={current().code}>
                    {(code) => <CopyButton label="Copy code" text={code()} />}
                  </Show>
                  <Show when={command()}>
                    {(cmd) => <CopyButton label="Copy command" text={cmd()} />}
                  </Show>
                </div>
              }
            >
              {(url) => (
                <form class="flex flex-col gap-2" onSubmit={(e) => void submitPaste(e)}>
                  <div class="flex items-center gap-2">
                    <span class="text-label text-ink-2">
                      Sign in in your browser, then paste the authorization code or callback URL:
                    </span>
                    <span class="flex-1" />
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => {
                        const target = url();
                        const desktop = globalThis as typeof globalThis & {
                          isTauri?: boolean;
                          __TAURI_INTERNALS__?: { invoke?: (command: string, args: { url: string }) => Promise<unknown> };
                        };
                        if (desktop.isTauri && target.startsWith("https:")) {
                          void desktop.__TAURI_INTERNALS__?.invoke?.("sign_in_open_browser", { url: target }).catch(() => {});
                        } else {
                          window.open(target, "_blank", "noopener,noreferrer");
                        }
                      }}
                    >
                      Open sign-in page
                    </Button>
                  </div>
                  <div class="flex items-center gap-2">
                    <Input
                      type="password"
                      autocomplete="off"
                      aria-label="Authorization code or callback URL"
                      placeholder="Paste code or callback URL"
                      value={pasted()}
                      onInput={(e) => setPasted(e.currentTarget.value)}
                      onKeyDown={(e) => e.stopPropagation()}
                    />
                    <Button type="submit" size="sm" variant="primary" disabled={submitting() || !pasted().trim()}>
                      {submitting() ? "Signing in…" : "Continue"}
                    </Button>
                  </div>
                </form>
              )}
            </Show>
          )}
        </Show>
        <Show when={terminal()}>
          <div class="flex min-w-0 flex-col gap-2">
            <div class="flex items-center gap-2">
              <span class="text-label text-ink-2">
                Run this command in your terminal to sign in, then reopen the picker:
              </span>
              <span class="flex-1" />
              <Show when={command()}>
                {(cmd) => <CopyButton label="Copy command" text={cmd()} />}
              </Show>
              <Button size="sm" variant="quiet" onClick={start}>
                Try again
              </Button>
            </div>
            <Show when={command()}>
              {(cmd) => (
                <code class="block max-w-models overflow-x-auto text-data text-ink-3 select-all">
                  {cmd()}
                </code>
              )}
            </Show>
          </div>
        </Show>
        <Show when={failed()}>
          {(err) => (
            <div class="flex items-center gap-2">
              <span class="text-label text-ink-2">{err().message}</span>
              <span class="flex-1" />
              <Show when={command()}>
                {(cmd) => <CopyButton label="Copy command" text={cmd()} />}
              </Show>
              <Button size="sm" variant="quiet" onClick={start}>
                Try again
              </Button>
            </div>
          )}
        </Show>
      </Show>
    </div>
  );
}

function CopyButton(props: { label: string; text: string }): JSX.Element {
  const [copied, setCopied] = createSignal(false);
  const copy = () => {
    void navigator.clipboard?.writeText(props.text);
    setCopied(true);
    setTimeout(() => setCopied(false), 2_000);
  };
  return (
    <Button size="sm" variant="quiet" onClick={copy}>
      {copied() ? "Copied" : props.label}
    </Button>
  );
}

/**
 * The bar under the columns: speed and mode when the agent offers them, the access level,
 * and the computer the turn runs on. Each choice is a short radio group laid out in a row
 * (the picked one carries the check), so the keys that move through the columns reach it.
 * Mode and access carry their icons. Turns use caller placement, so the computer is named
 * and offers nothing.
 */
function PickerSettings(props: { current: Resolved; change: (next: Change) => void }): JSX.Element {
  const me = auth.me();
  const labelled = (ids: readonly string[]) => ids.map((id) => ({ id, label: label(id) }));
  return (
    <div class="flex h-10 shrink-0 items-center gap-3 rounded-sm bg-tray px-1">
      <Show when={props.current.speed}>
        {(speed) => (
          <Choice
            name="Speed"
            options={labelled(props.current.agent.info.speeds)}
            value={speed()}
            onPick={(next) => props.change({ speed: next })}
          />
        )}
      </Show>
      <Show when={props.current.mode}>
        {(mode) => (
          <Choice
            name="Mode"
            options={labelled(props.current.agent.info.modes)}
            icon={(id) => <ModeIcon mode={id} />}
            value={mode()}
            onPick={(next) => props.change({ mode: next })}
          />
        )}
      </Show>
      <Choice
        name="Access level"
        options={(["full", "ask"] as const).map((id) => ({ id, label: ACCESS_LABEL[id] }))}
        icon={(id) => <AccessIcon access={id as Access} />}
        value={props.current.access}
        onPick={(next) => props.change({ access: next as Access })}
      />
      <span class="flex-1" />
      {/* A fact, not a choice: kept out of the menu's own tree, where plain text is skipped or misread. */}
      <span aria-hidden="true" class="inline-flex h-8 items-center gap-2 px-2 text-label text-ink-3">
        <Icon path={computerIcon} size={12} />
        <span>{me.device.name}</span>
      </span>
    </div>
  );
}

/** One choice in the bar: its options side by side (each with its icon when it has one), after a quiet word when it has one ("Setup"). */
function Choice(props: {
  name: string;
  title?: string;
  icon?: (id: string) => JSX.Element;
  options: readonly { id: string; label: string }[];
  value: string;
  onPick: (id: string) => void;
}): JSX.Element {
  return (
    <Menu.RadioGroup
      name={props.name}
      aria-label={props.name}
      value={props.value}
      onValueChange={props.onPick}
      class="flex items-center"
    >
      <Show when={props.title}>
        {(title) => <span class="px-2 text-label font-normal text-ink-3 select-none">{title()}</span>}
      </Show>
      {/* Apart, so each check reads as its own option's. */}
      <div class="flex items-center gap-1">
        <For each={props.options}>
          {(option) => (
            <Menu.RadioItem
              value={option.id}
              class="gap-2 text-label font-medium text-ink-2 data-checked:text-ink"
            >
              {props.icon?.(option.id)}
              {option.label}
            </Menu.RadioItem>
          )}
        </For>
      </div>
    </Menu.RadioGroup>
  );
}
