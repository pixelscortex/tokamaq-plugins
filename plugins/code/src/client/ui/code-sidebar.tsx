import { For, Show, createEffect, createMemo, createSignal, onCleanup } from "solid-js";
import type { JSX } from "@solidjs/web";
import type { Id } from "@tokamaq/sdk";
import { state, useClient } from "@tokamaq/sdk/client";
import { HoverCard, HoverCardContent, HoverCardTrigger } from "@ui-sdk/solid/hover-card";
import { Button, Icon, Menu, Row, ScrollArea, StatusIcon, icons } from "@tokamaq/ui";
import { AgentMarkSlot, type Thread } from "plugin:chat/client";
import {
  basenameOf,
  groupCodeThreads,
  type GroupedThread,
  type ProjectGroup,
  type SavedProject,
} from "../../shared/project-groups";
import { age, elapsed, isWorking, modelOf, workLine, type AgentStatuses } from "../lib/agent-status";
import { archiveIcon, folderIcon } from "../lib/icons";
import { outcomeOf, readRepos, reposOf } from "../lib/repo-summary";
import { rememberClient } from "../lib/runner";
import { Counts } from "./counts";
import { NewProjectDialog, type NewProject } from "./new-project-dialog";
import { ThreadCard, statusIcon } from "./thread-card";

/** A project lists its latest threads; the rest wait behind "Show 9 more". */
const SHOWN_THREADS = 5;

/** The projects a person folded, and those they opened in full; kept while the window is open, across tabs. */
const foldedProjects = state<readonly string[]>([]);
const fullProjects = state<readonly string[]>([]);

const toggled = (ids: readonly string[], id: string) =>
  ids.includes(id) ? ids.filter((other) => other !== id) : [...ids, id];

export interface CodeSidebarProps {
  readonly projects: readonly SavedProject[];
  readonly threads: readonly Thread[];
  /** What each thread's agent is doing; empty without ai. */
  readonly statuses: AgentStatuses;
  readonly currentThreadId: Id<"threads"> | undefined;
  readonly onSelectThread: (threadId: Id<"threads">) => void;
  /** Settles a thread, or reopens a settled one. */
  readonly onSettle: (threadId: Id<"threads">, settled: boolean) => void;
  readonly onNewThreadInProject: (group: ProjectGroup<Thread>) => void;
  readonly onCreateProject: (input: NewProject) => Promise<void>;
  readonly onAddRepository: (projectId: string) => void;
  readonly onProjectSettings: (projectId: string) => void;
  readonly onRemoveProject: (projectId: string) => void;
}

/**
 * Code's sidebar (Paper "Flow · Code sidebar rework", C): projects with their
 * threads, newest first. A thread's second line says which agent ran last, or what
 * it does now, and what the thread has produced. Only a working one gets an icon,
 * and one that waits for this person moves to "Needs you" at the top. The agents a thread started are in the card beside its row.
 */
export function CodeSidebar(props: CodeSidebarProps): JSX.Element {
  const [creating, setCreating] = createSignal(false);
  const [now, setNow] = createSignal(Date.now(), { ownedWrite: true });
  const groups = createMemo(() => groupCodeThreads(props.projects, props.threads));
  const [expanded, setExpanded] = createSignal(false);
  const entries = createMemo(() => groups().flatMap((group) => group.threads));


  // Seconds matter only beside a running turn; ages change by the minute.
  let ticks = 0;
  const timer = setInterval(() => {
    if (++ticks % 60 === 0 || [...props.statuses.values()].some(isWorking)) setNow(Date.now());
  }, 1000);
  onCleanup(() => clearInterval(timer));

  /** Threads, and agents they started, with a question only this person can answer. */
  const asking = createMemo(() => {
    const asks = (thread: Thread) => props.statuses.get(thread._id)?.question !== undefined;
    return entries().flatMap((entry): GroupedThread<Thread>[] => [
      ...(asks(entry.thread) ? [entry] : []),
      ...entry.children.filter(asks).map((thread) => ({ thread, children: [] })),
    ]);
  });
  const isAsking = (id: string) => asking().some((entry) => entry.thread._id === id);
  const settled = () => entries().filter((entry) => entry.thread.archived && !isAsking(entry.thread._id));
  const holdsCurrent = (entry: GroupedThread<Thread>) =>
    entry.thread._id === props.currentThreadId || entry.children.some((child) => child._id === props.currentThreadId);

  const listed = (group: ProjectGroup<Thread>) => group.threads.filter((entry) => !entry.thread.archived && !isAsking(entry.thread._id));
  /** Past the first few, a thread still shows while it works or is open. */
  const shown = (group: ProjectGroup<Thread>) =>
    fullProjects().includes(group.id)
      ? listed(group)
      : listed(group).filter(
          (entry, index) =>
            index < SHOWN_THREADS || holdsCurrent(entry) || isWorking(props.statuses.get(entry.thread._id)),
        );
  const isFolded = (group: ProjectGroup<Thread>) => foldedProjects().includes(group.id);

  /** The card's thread, looked up again so the card stays live. */
  const entryOf = (id: unknown) =>
    entries().find((entry) => entry.thread._id === id) ?? asking().find((entry) => entry.thread._id === id);

  /** "New code thread" starts where the person is working: the open thread's project, else the newest. */
  function newThread() {
    const usable = groups().filter((group) => group.repos.length > 0);
    const target = usable.find((group) => group.threads.some(holdsCurrent)) ?? usable[0];
    if (target) props.onNewThreadInProject(target);
    else setCreating(true);
  }

  return (
    <nav aria-label="Code projects" class="flex min-h-0 flex-1 flex-col gap-4">
      <Row as="button" lead={<Icon path={icons.add} />} onClick={newThread}>
        New code thread
      </Row>

      <HoverCard>
        <ScrollArea class="min-h-0 flex-1" label="Projects">
          <div class="flex flex-col gap-5 pb-2">
            <Show when={asking().length > 0}>
              <section aria-label="Needs you" class="flex flex-col">
                <h2 class="flex h-6 items-center px-2 text-label font-normal text-ink-3">Needs you</h2>
                <For each={asking()} keyed={(entry) => entry.thread._id}>
                  {(entry) => (
                    <ThreadRow
                      entry={entry()}
                      statuses={props.statuses}
                      selected={entry().thread._id === props.currentThreadId}
                      now={now()}
                      onSelect={props.onSelectThread} onSettle={props.onSettle}
                    />
                  )}
                </For>
              </section>
            </Show>

            <For each={groups()} keyed={(group) => group.id}>
              {(group) => (
                <section aria-label={group().name} data-part="project-group" class="flex flex-col">
                  <div class="group/project flex items-center">
                    <Row
                      as="button"
                      class="flex-1"
                      aria-expanded={isFolded(group()) ? "false" : "true"}
                      title={group().repos.map(basenameOf).join(", ")}
                      lead={<Icon path={folderIcon} class="text-ink" />}
                      trail={<Show when={isFolded(group())}>{listed(group()).length}</Show>}
                      onClick={() => foldedProjects.set((ids) => toggled(ids, group().id))}
                    >
                      <span class="font-medium text-ink">{group().name}</span>
                    </Row>
                    <Show when={group().savedId}>
                      {(projectId) => (
                        <Menu.Root onAction={(value: string) => {
                          if (value === "add") props.onAddRepository(projectId());
                          if (value === "settings") props.onProjectSettings(projectId());
                          if (value === "remove") props.onRemoveProject(projectId());
                        }}>
                          {/* Quiet until the project is pointed at, but always there for the keyboard. */}
                          <Menu.Trigger variant="ghost" icon={icons.more} label={`${group().name} actions`}
                            class="opacity-0 group-hover/project:opacity-100 focus-visible:opacity-100 data-open:opacity-100" />
                          <Menu.Content align="start">
                            <Menu.Item value="add">Add repository…</Menu.Item>
                            <Menu.Item value="settings">Project settings</Menu.Item>
                            <Menu.Separator />
                            <Menu.Item value="remove">Remove project…</Menu.Item>
                          </Menu.Content>
                        </Menu.Root>
                      )}
                    </Show>
                    {/* An unlinked project has no folder to start a thread in. */}
                    <Show when={group().repos.length > 0}>
                      <Button
                        variant="ghost"
                        icon={icons.add}
                        label={`New thread in ${group().name}`}
                        onClick={() => props.onNewThreadInProject(group())}
                      />
                    </Show>
                  </div>

                  <Show when={!isFolded(group())}>
                    <For each={shown(group())} keyed={(entry) => entry.thread._id}>
                      {(entry) => (
                        <ThreadRow
                          entry={entry()}
                          statuses={props.statuses}
                          selected={
                            holdsCurrent(entry()) && !(props.currentThreadId && isAsking(props.currentThreadId))
                          }
                          now={now()}
                          onSelect={props.onSelectThread} onSettle={props.onSettle}
                        />
                      )}
                    </For>
                    <Show when={listed(group()).length > SHOWN_THREADS}>
                      <Show when={fullProjects().includes(group().id) || shown(group()).length < listed(group()).length}>
                        <button
                          type="button"
                          class="h-8 cursor-pointer rounded-sm ps-8 text-start text-label font-normal text-ink-3 hover:bg-hover focus-ring"
                          onClick={() => fullProjects.set((ids) => toggled(ids, group().id))}
                        >
                          {fullProjects().includes(group().id)
                            ? "Show less"
                            : `Show ${listed(group()).length - shown(group()).length} more`}
                        </button>
                      </Show>
                    </Show>
                  </Show>
                </section>
              )}
            </For>

            <Show when={settled().length}>
              <section aria-label="Settled threads" class="flex flex-col">
                <Row as="button" aria-expanded={expanded() ? "true" : "false"} onClick={() => setExpanded(!expanded())}>
                  Settled ({settled().length})
                </Row>
                <Show when={expanded()}>
                  <For each={settled()} keyed={(entry) => entry.thread._id}>
                    {(entry) => <ThreadRow entry={entry()} statuses={props.statuses}
                      selected={holdsCurrent(entry())} now={now()} onSelect={props.onSelectThread} onSettle={props.onSettle} />}
                  </For>
                </Show>
              </section>
            </Show>
            <Show when={groups().length === 0}>
              <p class="px-2 text-label font-normal text-ink-3">
                A project groups one or more repositories. Its threads run with all of them attached.
              </p>
            </Show>
            <Row as="button" lead={<Icon path={icons.add} />} onClick={() => setCreating(true)}>
              <span class="text-ink-3">New project</span>
            </Row>
          </div>
        </ScrollArea>

        <HoverCardContent
          side="right"
          align="start"
          sideOffset={16}
          collisionPadding={16}
          aria-label="Thread details"
          class="z-50 m-0 flex max-h-(--available-height) w-thread-card flex-col gap-3 overflow-y-auto rounded-md border-0 surface-card p-4 inset-ring inset-ring-edge shadow-float outline-none"
        >
          {(card: { payload?: unknown }) => (
            <Show when={entryOf(card.payload)}>
              {(entry) => (
                <ThreadCard entry={entry()} statuses={props.statuses} now={now()} onSelect={props.onSelectThread} />
              )}
            </Show>
          )}
        </HoverCardContent>
      </HoverCard>

      <NewProjectDialog open={creating()} onOpenChange={setCreating} onCreate={props.onCreateProject} />
    </nav>
  );
}

/** The title, then the last agent and what the thread has produced. A thread no agent ran in is one line. Resting on it, or focusing it, opens the card. */
function ThreadRow(props: {
  readonly entry: GroupedThread<Thread>;
  readonly statuses: AgentStatuses;
  readonly selected: boolean;
  readonly now: number;
  readonly onSelect: (threadId: Id<"threads">) => void;
  readonly onSettle: (threadId: Id<"threads">, settled: boolean) => void;
}): JSX.Element {
  const client = useClient();
  rememberClient(client);
  const thread = () => props.entry.thread;
  const status = () => props.statuses.get(thread()._id);
  // Git is read again only when the thread moves on: a message, or a turn that starts or ends.
  createEffect(
    () => thread().folder?.kind === "chosen" ? [thread()._id, `${thread().updatedAt}:${status()?.state ?? ""}:${thread().archived ? "settled" : ""}`] as const : undefined,
    (next) => { if (next) void readRepos(client, next[0], next[1]); },
  );
  const outcome = () => outcomeOf(reposOf(thread()._id));
  const icon = () => {
    const shape = statusIcon(status()?.state);
    return shape === "done" ? undefined : shape;
  };
  const agents = () =>
    props.entry.children.filter((child) => isWorking(props.statuses.get(child._id))).length +
    (status()?.helpers.filter((helper) => helper.state === "running").length ?? 0);
  const line = () => workLine(status(), agents()) ?? (status() ? modelOf(status()!) : undefined);
  const time = () => {
    const run = status();
    return run?.state === "running" && run.startedAt
      ? elapsed(run.startedAt, props.now)
      : age(thread().updatedAt, props.now);
  };

  // A thread an agent started settles with its parent, and a working one is not done.
  const canSettle = () => !thread().parentThreadId && !isWorking(status());

  return (
    <div class="group/thread relative flex flex-col">
    <HoverCardTrigger
      payload={thread()._id}
      onClick={() => props.onSelect(thread()._id)}
      render={(attrs: Record<string, unknown>) => (
        <Row
          {...attrs}
          as="button"
          data-part="code-thread"
          kind={line() ? "double" : "single"}
          selected={props.selected}
          aria-current={props.selected ? "true" : undefined}
          lead={
            <Show when={icon()}>
              {(shape) => (
                <span class={["flex", shape() === "running" && "text-ink"]}>
                  <StatusIcon status={shape()} />
                </span>
              )}
            </Show>
          }
          trail={<span class={canSettle() ? "group-focus-within/thread:invisible group-hover/thread:invisible" : undefined}>{time()}</span>}
          detail={
            <>
              <Show when={status()}>{(run) => <AgentMarkSlot agentId={run().agent.id} size={12} />}</Show>
              <span class="min-w-0 flex-1 truncate font-normal">{line()}</span>
              <Show when={outcome()}>
                {(made) => (
                  <span data-part="thread-outcome" class="flex max-w-1/2 shrink-0 items-center gap-1 text-data">
                    {made().kind === "counts" ? <Counts {...(made() as { added: number; removed: number })} />
                      : <span class={["truncate", made().kind === "branch" && "font-mono"]}>
                          {(made() as { text?: string; branch?: string }).text ?? (made() as { branch?: string }).branch}
                        </span>}
                  </span>
                )}
              </Show>
            </>
          }
        >
          <span class={isWorking(status()) ? "text-ink" : undefined}>{thread().title}</span>
        </Row>
      )}
    />
    {/* Takes the time's place while the row is pointed at or focused: same end edge, no fill and
        no fade, so nothing on the row seems to move. */}
    <Show when={canSettle()}>
      <Button variant="bare" size="sm" icon={archiveIcon} label={`${thread().archived ? "Reopen" : "Settle"} ${thread().title}`}
        class="absolute end-2 top-1 justify-end opacity-0 group-focus-within/thread:opacity-100 group-hover/thread:opacity-100"
        onClick={() => props.onSettle(thread()._id, !thread().archived)} />
    </Show>
    </div>
  );
}
