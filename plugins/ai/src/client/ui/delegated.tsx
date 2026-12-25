import { For, Show, type Accessor } from "solid-js";
import type { JSX } from "@solidjs/web";
import { Button, Icon, StatusIcon, icons } from "@tokamaq/ui";
import { showThread } from "plugin:chat/client";
import { delegatedIcon, openIcon } from "../lib/icons";
import {
  childName,
  clock,
  delegatedUsage,
  doingParts,
  duration,
  endReason,
  runsLabel,
  settledTasks,
  taskRuns,
  taskTitle,
  usageLine,
  useClock,
  type Delegated,
} from "../lib/replies";
import { AgentMark } from "./agent-mark";
import { StepRow } from "./steps";

/**
 * The tasks a turn delegated, hanging off its spine while it runs (Paper
 * "Flow · AI turns & delegation", artboard 2): a "Delegated · 3 runs of 2
 * tasks" label with the children's usage, then one card per run. A card says
 * how the child is doing (its status icon, never a coloured name), the task,
 * the child's agent and model, the step it is on or why it ended, its time and
 * usage, "Retry 2" for a task the parent tried again, and Open, which shows
 * the child thread. A running child shows its last two steps under a hairline.
 */
export function DelegatedGroup(props: { delegated: readonly Delegated[] }): JSX.Element {
  const usage = () => {
    const total = delegatedUsage(props.delegated);
    return total && usageLine(total);
  };
  return (
    <section aria-label="Delegated tasks" data-part="delegated" class="flex flex-col">
      <div class="flex h-6 items-center gap-2 ps-6 pe-2">
        <span class="flex w-4 shrink-0 justify-center text-ink-2">
          <Icon path={delegatedIcon} size={12} />
        </span>
        <span class="shrink-0 text-label text-ink-2">Delegated</span>
        <span class="min-w-0 flex-1 truncate text-label text-ink-3">· {runsLabel(props.delegated)}</span>
        <Show when={usage()}>{(text) => <span class="shrink-0 text-data text-ink-3">{text()}</span>}</Show>
      </div>
      <ul class="flex flex-col gap-1 py-1">
        <For each={taskRuns(props.delegated)} keyed={(entry) => entry.run._id}>
          {(entry) => <ChildCard task={() => entry().run} retry={entry().retry} />}
        </For>
      </ul>
    </section>
  );
}

/** One child run on the parent's spine: a short tick from the spine, then the card. */
function ChildCard(props: { task: Accessor<Delegated>; retry: number }): JSX.Element {
  const task = () => props.task();
  const open = () => task().state === "starting" || task().state === "running";
  const now = useClock(open);
  const elapsed = () =>
    open() ? clock(now() - task().createdAt) : duration((task().finishedAt ?? now()) - task().createdAt);
  const usage = () => {
    const reported = task().usage;
    return reported && usageLine(reported);
  };
  return (
    <li
      data-part="delegated-task"
      data-state={task().state}
      class="flex items-start motion-safe:transition-all motion-safe:duration-300 starting:translate-y-1 starting:opacity-0"
    >
      <span aria-hidden="true" class="flex h-12 w-6 shrink-0 items-center ps-2">
        <span class="w-3 border-t-2 border-edge" />
      </span>
      <div
        class={[
          "flex min-w-0 flex-1 flex-col rounded-sm bg-hover inset-ring",
          open() ? "inset-ring-edge" : "inset-ring-edge-soft",
        ]}
      >
        <div class="flex h-12 items-center gap-3 px-2">
          <div class="flex min-w-0 flex-1 flex-col">
            <div class="flex h-5 min-w-0 items-center gap-2">
              <ChildStatus task={task()} />
              <span
                class={["min-w-0 truncate text-row font-medium", open() ? "text-ink" : "text-ink-2"]}
                title={taskTitle(task())}
              >
                {taskTitle(task())}
              </span>
              <Show when={props.retry > 1}>
                <span class="flex h-5 shrink-0 items-center rounded-xs bg-chip px-2 text-label text-ink-2">
                  Retry {props.retry}
                </span>
              </Show>
            </div>
            <div class="flex h-4 min-w-0 items-center gap-2 ps-6">
              <AgentMark agentId={task().agent.id} modelId={task().model} size={12} class="text-ink-3" />
              <span class="shrink-0 text-data text-ink-2">{childName(task())}</span>
              <ChildDetail task={task()} />
            </div>
          </div>
          <div class="flex shrink-0 flex-col items-end">
            <span class={["flex h-5 items-center text-data", open() ? "text-ink" : "text-ink-3"]}>
              {elapsed()}
            </span>
            <Show when={usage()}>{(text) => <span class="text-data text-ink-3">{text()}</span>}</Show>
          </div>
          <OpenChild task={task()} />
        </div>
        <Show when={open() && task().peek?.length}>
          <ul aria-label="Latest steps" class="flex flex-col border-t border-edge-soft px-2 pt-1 pb-1">
            <For each={task().peek ?? []} keyed={(step) => step._id}>
              {(step) => <StepRow step={step()} now={now()} />}
            </For>
          </ul>
        </Show>
      </div>
    </li>
  );
}

/** Running, done, failed, stopped, or waiting on the person, by shape; only failure and "needs you" are coloured. */
function ChildStatus(props: { task: Delegated }): JSX.Element {
  return (
    <Show
      when={props.task.state !== "stopped"}
      fallback={
        <span class="flex w-4 shrink-0 justify-center text-ink-3">
          <Icon path={icons.close} label="Stopped" />
        </span>
      }
    >
      <span class={["flex shrink-0", props.task.state === "running" ? "text-ink" : "text-ink-3"]}>
        <StatusIcon
          status={
            props.task.needsYou
              ? "needs-you"
              : props.task.state === "starting" || props.task.state === "running"
                ? "running"
                : props.task.state === "done"
                  ? "done"
                  : "failed"
          }
          {...(props.task.state === "starting" && { label: "Starting" })}
        />
      </span>
    </Show>
  );
}

/**
 * What the child is doing or how it ended, after its name: the step it is on
 * ("Editing src/pages/index.astro"), "Needs you", the reason it failed or
 * stopped, or the first line of its answer.
 */
function ChildDetail(props: { task: Delegated }): JSX.Element {
  const step = () => props.task.current;
  return (
    <Show
      when={
        (props.task.state === "running" || props.task.state === "starting") && !props.task.needsYou && step()
      }
      fallback={
        <span
          class={[
            "min-w-0 truncate text-label",
            props.task.state === "failed" || props.task.needsYou ? "text-ink-2" : "text-ink-3",
          ]}
        >
          {detailLine(props.task)}
        </span>
      }
    >
      {(current) => (
        <>
          <span class={["truncate text-label text-ink-2", doingParts(current()).detail ? "shrink-0" : "min-w-0"]}>{doingParts(current()).verb}</span>
          <span class="min-w-0 truncate text-data text-ink-3">{doingParts(current()).detail}</span>
        </>
      )}
    </Show>
  );
}

function detailLine(task: Delegated): string {
  if (task.needsYou) return "Needs you";
  switch (task.state) {
    case "starting":
      return "Starting";
    case "running":
      return "Working";
    case "failed":
      return endReason(task.error) ?? "Failed";
    case "stopped":
      return `Stopped${endReason(task.error) ? ` · ${endReason(task.error)}` : ""}`;
    case "done":
      return task.summaryLine ?? "Done";
  }
}

/** "Open ↗": shows the child thread; held until the child thread exists. */
function OpenChild(props: { task: Delegated; quiet?: boolean }): JSX.Element {
  return (
    <Button
      size="sm"
      variant={props.quiet ? "ghost" : "outline"}
      disabled={!props.task.childThreadId}
      onClick={() => {
        const threadId = props.task.childThreadId;
        if (threadId) showThread(threadId);
      }}
      lead={<Icon path={openIcon} size={12} />}
    >
      <span aria-hidden="true">Open</span>
      <span class="sr-only">{`Open ${taskTitle(props.task)}, ${childName(props.task)}, ${props.task.state}`}</span>
    </Button>
  );
}

/**
 * A finished reply's delegated tasks, quiet under its summary line (Paper
 * artboard 4): one half row per task, its latest run, with the child's mark
 * (or why it failed), agent and model, title, retries and time, and Open.
 */
export function DelegatedResults(props: { delegated: readonly Delegated[] }): JSX.Element {
  return (
    <ul aria-label="Delegated tasks" data-part="delegated" class="flex flex-col">
      <For each={settledTasks(props.delegated)} keyed={(entry) => entry.task._id}>
        {(entry) => (
          <li
            data-part="delegated-task"
            data-state={entry().task.state}
            class="flex h-6 min-w-0 items-center gap-2 ps-8"
          >
            <span class="flex w-4 shrink-0 justify-center text-ink-3">
              <Show
                when={entry().task.state === "done"}
                fallback={
                  <Show
                    when={entry().task.state === "failed"}
                    fallback={<Icon path={icons.close} size={12} label="Stopped" />}
                  >
                    <StatusIcon status="failed" size={12} />
                  </Show>
                }
              >
                <AgentMark agentId={entry().task.agent.id} modelId={entry().task.model} size={12} />
              </Show>
            </span>
            <span class="shrink-0 text-data text-ink-2">{childName(entry().task)}</span>
            <span class="min-w-0 flex-1 truncate text-label text-ink-3" title={taskTitle(entry().task)}>
              {taskTitle(entry().task)}
            </span>
            <span class="shrink-0 text-data text-ink-3">
              {entry().retries > 0
                ? `${entry().retries} ${entry().retries === 1 ? "retry" : "retries"} · `
                : ""}
              {duration(entry().elapsedMs)}
            </span>
            <OpenChild task={entry().task} quiet />
          </li>
        )}
      </For>
    </ul>
  );
}
