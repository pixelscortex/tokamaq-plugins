import { Show, createEffect, createSignal, onCleanup, untrack } from "solid-js";
import type { JSX } from "@solidjs/web";
import type { Id, TokamaqClient } from "@tokamaq/sdk";
import { auth, useClient, useQuery, useShortcuts } from "@tokamaq/sdk/client";
import { holdSend, isDesktopWindow, type ComposerProps } from "plugin:chat/client";
import { errorText } from "../../shared/turn-shared";
import {
  agentCatalog,
  agents,
  api,
  machineNotice,
  notice,
  refreshAgents,
  rememberCatalog,
  unavailable,
  type AgentEntry,
} from "../lib/agents";
import {
  ACCESS_LABEL,
  creatorOnlyLine,
  deviceChoices,
  newThreadChoices,
  pick,
  storedChoices,
  type Change,
  type Resolved,
} from "../lib/choices";
import { watchQuestions } from "../lib/questions";
import { listenForQueue } from "../lib/turn";
import { activeFor, isLocalTurn, onTurnDraft, stopTurn, threadActiveTurn } from "../lib/turn-controls";
import { AgentPicker } from "./agent-picker";
import { AccessIcon } from "./picker-icons";

/**
 * The agent row under the composer box: the agent picker on the left (one chip that
 * opens one popover with columns, `ui/agent-picker.tsx`), a short line on the right.
 * Opening the picker asks every agent for its `info` again.
 * The choices belong to the thread (the new thread's stay in this window
 * until its first Send). A missing or signed-out agent's chip names only the agent,
 * its line says why, and Send stays off in this composer until it is fixed; the picker
 * always opens, so even a single agent can be asked again.
 *
 * Empty when no agent plugin can be reached, so chat stays plain chat. Each Send in this window begins a turn
 * with these choices (lib/turn.ts). The row also starts following this
 * person's waiting questions (lib/questions.ts) for the permission card.
 */
function ProfileSlot(_props: {
  readonly threadId: string | undefined;
  readonly refreshCatalog: (preferRemembered?: boolean) => void;
  readonly resetCatalog: () => void;
}): JSX.Element {
  return <span data-part="profileSlot" class="contents" />;
}

export function AgentRow(props: ComposerProps): JSX.Element {
  const client = useClient();
  void refreshAgents(client);
  watchQuestions(client);
  listenForQueue(client);
  // Warm up identity before the picker opens and reads its device name.
  const me = auth.me();
  const shortcuts = useShortcuts();
  const active = useQuery(client, api.turns.active, () => ({ threadId: props.threadId ?? "" }));
  createEffect(active.data, (turn) => {
    threadActiveTurn.set(turn ?? null);
    return () => {
      if (untrack(threadActiveTurn) === turn) threadActiveTurn.set(null);
    };
  });
  createEffect(
    () => {
      const turn = activeFor(props.threadId);
      return turn?.stoppingAt === undefined && isLocalTurn(turn) ? turn?._id : undefined;
    },
    (turnId) =>
      turnId ? shortcuts.registerShortcut("escape", () => void stopTurn(client, turnId, true)) : undefined,
  );
  return (
    <Show
      when={props.threadId}
      fallback={<Row client={client} threadId={undefined} resolved={newThreadChoices} turnLine={() => undefined} />}
    >
      {(threadId) => <OpenThreadRow client={client} threadId={threadId()} senderId={() => me.id} />}
    </Show>
  );
}

/**
 * An open thread's row: its stored choices, live; this device's last picks until it has any.
 * A member without a folder here sees who started the thread; their Send posts text.
 */
function OpenThreadRow(props: {
  client: TokamaqClient;
  threadId: string;
  senderId: () => string;
}): JSX.Element {
  const turnLine = () => {
    const turn = activeFor(props.threadId);
    if (!turn) return;
    if (turn.stoppingAt !== undefined) return "Stopping…";
    if (isLocalTurn(turn)) return "esc to stop";
    if (canRun.data() && turn.sender.id !== props.senderId()) return `Messages wait for ${turn.sender.name}'s turn`;
  };
  const stored = useQuery(props.client, api.choices.get, () => ({ threadId: props.threadId as Id<"threads"> }));
  const creator = useQuery(props.client, api.choices.creator, () => ({ threadId: props.threadId as Id<"threads"> }));
  const canRun = useQuery(props.client, api.turns.canRun, () => ({ threadId: props.threadId }));
  const loading = () => stored.loading() || creator.loading() || canRun.loading();
  // The picker takes over the hold once we know who can run this thread.
  onCleanup(holdSend((composer) => composer.threadId === props.threadId && loading()));
  onCleanup(
    onTurnDraft(
      props.client,
      () => props.threadId,
      () => canRun.data() === true,
      props.senderId,
    ),
  );
  const resolved = (catalog?: readonly AgentEntry[]) => {
    const choices = stored.data();
    return choices ? storedChoices(choices, catalog) : deviceChoices(undefined, catalog);
  };
  return (
    <Show when={!loading()}>
      <Show
        when={!canRun.data() && creator.data()}
        fallback={
          <Row
            client={props.client}
            threadId={props.threadId}
            resolved={resolved}
            turnLine={turnLine}
          />
        }
      >
        {(started) => (
          <div role="group" aria-label="Agent" class="flex h-8 shrink-0 items-center ps-4 pe-3">
            <span role="status" class="text-label text-ink-3">
              {turnLine() ?? creatorOnlyLine(started().name)}
            </span>
          </div>
        )}
      </Show>
    </Show>
  );
}

function Row(props: {
  client: TokamaqClient;
  threadId: string | undefined;
  resolved: (catalog?: readonly AgentEntry[]) => Resolved | undefined;
  turnLine: () => string | undefined;
}): JSX.Element {
  let row: HTMLDivElement | undefined;
  const [catalog, setCatalog] = createSignal<readonly AgentEntry[] | undefined>(undefined);
  const [checking, setChecking] = createSignal(true);
  const [checkFailed, setCheckFailed] = createSignal(false);
  let revision = 0;
  let catalogJson: string | undefined;
  let retired = false;
  onCleanup(() => {
    revision++;
    retired = true;
  });
  const resetCatalog = () => {
    if (retired) return;
    revision++;
    rememberCatalog(props.client, props.threadId, undefined);
    setCatalog(undefined);
    setCheckFailed(false);
    setChecking(false);
    catalogJson = undefined;
  };
  const refreshCatalog = (check = true) => {
    if (retired) return;
    if (check) setChecking(true);
    const request = ++revision;
    const apply = (list: Awaited<ReturnType<typeof agentCatalog>>) => {
      if (request !== revision) return;
      // An unreachable desktop Runner is not a successful empty catalog.
      setCheckFailed(!list && isDesktopWindow());
      rememberCatalog(props.client, props.threadId, list);
      const json = JSON.stringify(list);
      if (json !== catalogJson) {
        catalogJson = json;
        setCatalog(list);
      }
      setChecking(false);
    };
    void agentCatalog(props.client, props.threadId, check).then(
      (list) => {
        if (list || checking()) apply(list);
        if (check && request === revision && list?.some(({ info }) => info.remembered)) {
          void agentCatalog(props.client, props.threadId, false).then((fresh) => {
            if (fresh) apply(fresh);
          }, () => {});
        }
      },
      () => {
        if (request === revision && checking()) apply(undefined);
      },
    );
  };
  // The unscoped agent list can report a local sign-out while this thread's
  // profile supplies credentials. Wait for the scoped answer before showing setup problems.
  queueMicrotask(() => refreshCatalog());
  const resolved = () => props.resolved(catalog());
  const notOffered = () => {
    const current = resolved();
    const list = catalog();
    return Boolean(
      current &&
      list &&
      agents().some((entry) => entry.id === current.agent.id) &&
      !list.some((entry) => entry.id === current.agent.id),
    );
  };
  const missing = () => {
    // Until discovery answers, no selection doesn't mean this is plain chat.
    if (checking()) return "Checking agents…";
    if (checkFailed()) return "Couldn’t check agents.";
    const current = resolved();
    if (!current) return;
    return notOffered()
      ? "Pick an available agent or change your selection."
      : unavailable(current.agent);
  };
  onCleanup(holdSend((composer) => composer.threadId === props.threadId && missing() !== undefined));
  const refresh = (open: boolean) => {
    if (!open) return;
    void refreshAgents(props.client);
    refreshCatalog(false);
  };
  const change = (current: Resolved, next: Change) =>
    void pick(props.client, props.threadId, current, next).catch((cause: unknown) =>
      notice.set(errorText(cause)),
    );
  return (
    <Show when={!checkFailed() && resolved()} fallback={
      <Show when={missing()}>
        {(line) => (
          <div class="flex h-8 items-center justify-end gap-2 pe-3 text-label">
            <span role="status" class="text-ink-3">{line()}</span>
            <Show when={checkFailed() && !checking()}>
              <button type="button" class="focus-ring text-ink" onClick={() => refreshCatalog()}>Retry</button>
            </Show>
          </div>
        )}
      </Show>
    }>
      {(current) => (
        <div
          ref={(element: HTMLDivElement) => (row = element)}
          role="group"
          aria-label="Agent"
          class="flex h-8 shrink-0 items-center gap-1 ps-1 pe-3"
        >
          <ProfileSlot
            threadId={props.threadId}
            refreshCatalog={refreshCatalog}
            resetCatalog={resetCatalog}
          />
          <AgentPicker
            client={props.client}
            current={current()}
            threadId={props.threadId}
            agents={catalog() ?? agents()}
            notOffered={notOffered()}
            refreshCatalog={refreshCatalog}
            resetCatalog={resetCatalog}
            missing={missing()}
            anchor={() => row?.parentElement ?? undefined}
            onOpen={refresh}
            change={(next) => change(current(), next)}
          />
          <Show when={missing() === undefined}>
            <Glance current={current()} />
          </Show>
          <span class="flex-1" />
          <span data-part="statusExtras" class="contents" />
          <Show when={machineNotice() ?? notice() ?? props.turnLine() ?? missing()}>
            {(line) => (
              <span role="status" class="text-label text-ink-3">
                {line()}
              </span>
            )}
          </Show>
        </div>
      )}
    </Show>
  );
}

/**
 * The access level at a glance after the chip (Paper "Flow · Contrast + agent picker
 * (proposal)"): quiet text with its icon, changed in the picker.
 */
function Glance(props: { current: Resolved }): JSX.Element {
  return (
    <span class="flex h-8 items-center gap-2 ps-3 pe-2 text-row font-medium text-ink-2">
      <AccessIcon access={props.current.access} class="text-ink-3" />
      {ACCESS_LABEL[props.current.access]}
    </span>
  );
}
