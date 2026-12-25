import { For, Show, type Accessor } from "solid-js";
import type { JSX } from "@solidjs/web";
import { useClient } from "@tokamaq/sdk/client";
import { Icon, StatusIcon, icons } from "@tokamaq/ui";
import { Markdown, type MessageProps } from "plugin:chat/client";
import type { Task } from "../../contracts";
import { fileIcon, pendingIcon, tasksIcon } from "../lib/icons";
import { delegatedUsage, usageLine, useTurn, type Turn } from "../lib/replies";
import { live } from "./reply-work";
import { Spinning } from "./spinning";

/**
 * Under the reply's text: the agent's to-do list as "Tasks", its plan as a
 * card, and the turn's usage, small, at the end. Cards follow Paper "Thread
 * ideas", "Widget · plan" (the count alone heads the to-do list); the 16 px space between text and card is
 * the article's 8 plus this block's 8.
 */
export function ReplyCards(props: MessageProps): JSX.Element {
  const turn = useTurn(useClient(), props);
  return (
    <Show when={turn()}>
      {(t) => (
        <div class="flex flex-col gap-4 pt-2 empty:hidden">
          <Show when={t().tasks?.length}>
            <TasksCard tasks={t().tasks!} waiting={t().state === "waiting"} />
          </Show>
          <Show when={t().plan}>{(plan) => <PlanCard text={plan()} />}</Show>
          <Show when={!live(t())}>
            <Usage turn={t} />
          </Show>
        </div>
      )}
    </Show>
  );
}

/** A card on the tray across the thread column: a header row, then its rows. */
const card = "flex w-full max-w-thread flex-col rounded-md bg-hover inset-ring inset-ring-edge-soft pt-1 pb-2";
const cardRow = "flex h-8 items-center gap-2 px-3";

/** Segments drawn in the progress bar; a longer list keeps the count and drops the bar. */
const SEGMENTS = 12;

/**
 * The agent's to-do list (Paper artboard 3, "Tasks card"): "Tasks", a
 * segmented bar with one segment per item (done, current, to do) and "2 of 4".
 * The current item is in ink; while the turn waits on a question it carries
 * the lock, since that is the item waiting on the person.
 */
function TasksCard(props: { tasks: readonly Task[]; waiting: boolean }): JSX.Element {
  const done = () => props.tasks.filter((task) => task.state === "done").length;
  return (
    <section aria-label="Tasks" class={card}>
      <div class={cardRow}>
        <span class="flex w-4 shrink-0 justify-center text-ink">
          <Icon path={tasksIcon} />
        </span>
        <span class="min-w-0 flex-1 text-row font-medium text-ink">Tasks</span>
        <Show when={props.tasks.length <= SEGMENTS}>
          <span aria-hidden="true" class="flex shrink-0 items-center gap-1">
            <For each={props.tasks}>
              {(task) => (
                <span
                  class={[
                    "w-5 border-t-2 motion-safe:transition-colors motion-safe:duration-300",
                    task.state === "done" ? "border-ink-2" : task.state === "running" ? "border-ink" : "border-edge",
                  ]}
                />
              )}
            </For>
          </span>
        </Show>
        <span class="shrink-0 ps-1 text-data text-ink-3" aria-label={`${done()} of ${props.tasks.length} done`}>
          {done()} of {props.tasks.length}
        </span>
      </div>
      <ul class="flex flex-col">
        <For each={props.tasks}>{(task) => <TaskRow task={task} waiting={props.waiting} />}</For>
      </ul>
    </section>
  );
}

function TaskRow(props: { task: Task; waiting: boolean }): JSX.Element {
  const task = () => props.task;
  const current = () => task().state === "running";
  return (
    <li class={cardRow} data-state={task().state}>
      <span class="flex w-4 shrink-0 justify-center text-ink-3">
        <Show
          when={current()}
          fallback={<Icon path={task().state === "done" ? icons.done : pendingIcon} />}
        >
          <Show when={props.waiting} fallback={<Spinning />}>
            <StatusIcon status="needs-you" label="Waits on you" />
          </Show>
        </Show>
      </span>
      <span
        class={[
          "min-w-0 flex-1 truncate text-row motion-safe:transition-colors motion-safe:duration-300",
          current() ? "font-medium text-ink" : task().state === "done" ? "text-ink-3" : "text-ink-2",
        ]}
      >
        {task().text}
      </span>
    </li>
  );
}

function PlanCard(props: { text: string }): JSX.Element {
  return (
    <section aria-label="Plan" class={card}>
      <div class={cardRow}>
        <span class="flex w-4 shrink-0 justify-center text-ink">
          <Icon path={fileIcon} />
        </span>
        <span class="text-label text-ink-2">Plan</span>
      </div>
      <div class="px-3 text-row text-ink-2">
        <Markdown text={props.text} />
      </div>
    </section>
  );
}

/**
 * "12.4k in · 1.1k out · $0.04", once the turn has ended and only if the agent
 * reported tokens. Codex counts while it works and Claude only at the end, so
 * a running count would show for one and not the other.
 * When the turn delegated, the children's usage follows, split from the
 * agent's own: "2.8k in · 412 out + 112k in · 5.0k out delegated".
 */
function Usage(props: { turn: Accessor<Turn> }): JSX.Element {
  const own = () => {
    const usage = props.turn().usage;
    return usage && usageLine(usage);
  };
  const delegated = () => {
    const usage = delegatedUsage(props.turn().delegated);
    return usage && usageLine(usage);
  };
  return (
    <Show when={own() || delegated()}>
      <p aria-label="Usage" class="flex flex-wrap items-center gap-x-2 text-data text-ink-3">
        <Show when={own()}>{(text) => <span>{text()}</span>}</Show>
        <Show when={delegated()}>
          {(text) => (
            <>
              <Show when={own()}>
                <span aria-hidden="true">+</span>
              </Show>
              <span>{text()} delegated</span>
            </>
          )}
        </Show>
      </p>
    </Show>
  );
}
