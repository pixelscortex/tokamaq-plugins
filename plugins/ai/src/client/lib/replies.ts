import type { ResultOf, TokamaqClient } from "@tokamaq/sdk";
import { useClient } from "@tokamaq/sdk/client";
import { createEffect, createSignal, onCleanup, type Accessor } from "solid-js";
import type { MessageProps } from "plugin:chat/client";
import { api } from "../../server/_generated/api";
import { kinds } from "./kinds";

/** One turn as `turns:replies` answers it: what its reply draws without being opened. */
export type Turn = ResultOf<typeof api.turns.replies>[number];
export type Helper = Turn["helpers"][number];
/** One delegated task as the parent's reply draws it (`reply-rows.ts`). */
export type Delegated = Turn["delegated"][number];
/** A tool step, as an opened actions line reads it (`turns:steps`). */
export type Step = NonNullable<ResultOf<typeof api.turns.steps>>["steps"][number];

/** A reply an agent wrote through `ai` (chat stores the agent as author `agent:<id>`). */
export function isAgentReply(props: MessageProps): boolean {
  return props.message.role === "assistant" && (props.message.author?.id.startsWith("agent:") ?? false);
}

/** One live `turns:replies` per thread, with its turns by reply id. */
interface Thread {
  users: number;
  byReply: Accessor<ReadonlyMap<string, Turn>>;
  stop: () => void;
}
const byClient = new WeakMap<TokamaqClient, Map<string, Thread>>();
/** Bumped when a thread's subscription starts or stops, so `shownTurn` notices one that appears. */
const [threadsChanged, setThreadsChanged] = createSignal(0, { ownedWrite: true });

/**
 * The turn that wrote this reply, live. Every part of every reply in a thread
 * reads one shared subscription for the whole thread, made by the first part
 * that asks and dropped when the last one unmounts, so a long thread costs one
 * subscription, not one per reply. Undefined until loaded and for a message
 * no turn wrote.
 */
export function useTurn(client: TokamaqClient, props: MessageProps): Accessor<Turn | undefined> {
  let threads = byClient.get(client);
  if (!threads) byClient.set(client, (threads = new Map()));
  const threadId = props.threadId;
  let thread = threads.get(threadId);
  if (!thread) {
    // A plain signal, not a memo: a memo would belong to the first reply's
    // component and stop when it unmounts, while other replies still read it.
    const [byReply, setByReply] = createSignal<ReadonlyMap<string, Turn>>(new Map(), { ownedWrite: true });
    const clear = () => setByReply(new Map());
    const unregister = client.onCacheReset?.(clear);
    const unsubscribe = client.subscribe(api.turns.replies, { threadId }, (event) => {
      if ("error" in event) clear();
      else
        setByReply(
          new Map(event.value.flatMap((turn) => (turn.replyId ? [[turn.replyId, turn] as const] : []))),
        );
    });
    thread = { users: 0, byReply, stop: () => { unsubscribe(); unregister?.(); } };
    threads.set(threadId, thread);
    setThreadsChanged((n) => n + 1);
  }
  const shared = thread;
  shared.users += 1;
  onCleanup(() => {
    shared.users -= 1;
    if (shared.users > 0) return;
    shared.stop();
    threads.delete(threadId);
    setThreadsChanged((n) => n + 1);
  });
  return () => shared.byReply().get(props.message._id);
}

/**
 * The turn that wrote this reply, read from the thread's subscription when one
 * of the reply's parts holds it, without subscribing; reactive. For an action's
 * `when`, which cannot own a subscription. The reply's other parts (`useTurn`)
 * open it, so it is there whenever the reply is drawn.
 */
export function shownTurn(props: MessageProps): Turn | undefined {
  threadsChanged();
  return byClient.get(useClient())?.get(props.threadId)?.byReply().get(props.message._id);
}

/** The current time, every second while `active` holds, for a running clock; still otherwise. */
export function useClock(active: Accessor<boolean>): Accessor<number> {
  const [now, setNow] = createSignal(Date.now(), { ownedWrite: true });
  createEffect(active, (ticking) => {
    if (!ticking) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  });
  return now;
}

/** A finished length of time, as the design writes it: 0.2s, 9.4s, 48s, 1m 12s, 1h 4m. */
export function duration(ms: number): string {
  const seconds = Math.max(0, ms) / 1000;
  if (seconds < 10) return `${seconds.toFixed(1)}s`;
  if (seconds < 60) return `${Math.floor(seconds)}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ${Math.floor(seconds % 60)}s`;
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

/** A running clock: 0:04, 1:12, 1:02:09. */
export function clock(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const seconds = String(total % 60).padStart(2, "0");
  const minutes = Math.floor(total / 60);
  if (minutes < 60) return `${minutes}:${seconds}`;
  return `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, "0")}:${seconds}`;
}

/** "1 action", "14 actions". */
export function actions(count: number): string {
  return `${count} ${count === 1 ? "action" : "actions"}`;
}

/** What a command does in its agent's words ("Run the unit tests"), when the agent said. */
export function saidOf(step: { kind?: Step["kind"]; detail?: string }): string | undefined {
  return step.kind === "command" ? step.detail : undefined;
}

/**
 * What the actions line says while a step runs, in two parts: the verb and
 * what it acts on ("Running" · `pnpm test auth`), or a helper's name and task
 * ("Explore" · "Find the cache"). A command its agent described says that instead.
 */
export function doingParts(step: NonNullable<Turn["current"]>): { verb: string; detail: string } {
  if (step.type === "helper") return { verb: step.name ?? "Helper", detail: step.title };
  const about = saidOf(step);
  return about ? { verb: about, detail: "" } : { verb: kinds[step.kind ?? "other"].verb, detail: step.title };
}

/** Token counts the way usage is read at a glance: 950, 12.4k, 1.2M. */
export function tokens(count: number): string {
  if (count < 1000) return String(count);
  if (count < 1_000_000) return `${trim(count / 1000)}k`;
  return `${trim(count / 1_000_000)}M`;
}

function trim(value: number): string {
  return value >= 100 ? String(Math.round(value)) : String(Number(value.toFixed(1)));
}

/**
 * The usage line at the end of a reply: "12.4k in · 1.1k out · $0.04".
 * Undefined when the agent reported no tokens at all (a turn stopped before
 * it was counted), where "0 in · 0 out" would say nothing.
 */
export function usageLine(usage: NonNullable<Turn["usage"]>): string | undefined {
  if (usage.inputTokens === 0 && usage.outputTokens === 0) return undefined;
  const parts = [`${tokens(usage.inputTokens)} in`, `${tokens(usage.outputTokens)} out`];
  if (usage.costUsd !== undefined)
    parts.push(usage.costUsd < 0.01 ? "<$0.01" : `$${usage.costUsd.toFixed(2)}`);
  return parts.join(" · ");
}

/** "Thought 14s" for a finished stretch of thinking; just "Thought" under a second. */
export function thought(ms: number | undefined): string {
  return ms !== undefined && ms >= 1000 ? `Thought ${duration(ms).replace(/\.\ds$/, "s")}` : "Thought";
}

/**
 * What the live head says while a turn runs, in one line: the state's icon,
 * a verb in ink and its detail ("Thinking · Writing the brief for Codex",
 * "Running · pnpm build", "Waiting · on Codex 6.3 Astra", "Needs you · to
 * approve a deploy"). Read in this order: a question, a Stop, the step in
 * progress, children still working, then what the agent reported last.
 * A step that began before the last steer (`carried`) is what the steer waits
 * on, so it reads "Waiting for · pnpm build".
 */
export function liveHead(turn: Turn, carried = false): {
  status: "running" | "needs-you";
  verb: string;
  detail?: string;
  mono?: boolean;
  /** For a question, what it is about (the command), in mono after the detail. */
  subject?: string;
} {
  if (turn.state === "waiting" && turn.question)
    return {
      status: "needs-you",
      verb: "Needs you",
      detail: `to ${turn.question.action}`,
      ...(turn.question.subject && { subject: turn.question.subject }),
    };
  if (turn.stoppingAt !== undefined) return { status: "running", verb: "Stopping" };
  const step = turn.current;
  if (step && step.type === "tool" && step.kind !== "other") {
    if (carried) return waitingFor(step);
    const { verb, detail } = doingParts(step);
    return { status: "running", verb, detail, mono: true };
  }
  const open = turn.delegated.filter((task) => task.state === "starting" || task.state === "running");
  if (open.length > 0 && (!step || step.kind === "other"))
    return {
      status: "running",
      verb: "Waiting",
      detail: `on ${open.map((task) => childName(task)).join(" and ")}`,
    };
  if (step) {
    if (carried) return waitingFor(step);
    const { verb, detail } = doingParts(step);
    return { status: "running", verb, detail };
  }
  if (turn.lastOutput === "thinking")
    return { status: "running", verb: "Thinking", ...(turn.thinkingHeadline && { detail: turn.thinkingHeadline }) };
  if (turn.lastOutput === "text") return { status: "running", verb: "Writing" };
  return { status: "running", verb: "Working" };
}

/** A described command by its sentence, any other step by what it acts on. */
function waitingFor(step: NonNullable<Turn["current"]>) {
  const about = saidOf(step);
  return { status: "running" as const, verb: "Waiting for", detail: about ?? step.title, mono: !about };
}

/**
 * A child agent as its Delegated row names it: the agent and the model it
 * runs ("Codex 6.3 Astra", "Claude Fable 5.2"), or just the agent.
 */
export function childName(task: Pick<Delegated, "agent" | "modelName">): string {
  const model = task.modelName?.replace(/^(default)\s*\(recommended\)$/i, "$1").trim();
  if (!model || /^default$/i.test(model)) return task.agent.name;
  return model.toLowerCase().startsWith(task.agent.name.toLowerCase()) ? model : `${task.agent.name} ${model}`;
}

/** A delegated task's title, or the agent's when an older task kept none. */
export function taskTitle(task: Pick<Delegated, "title" | "agent">): string {
  return task.title?.trim() || `${task.agent.name} task`;
}

/**
 * The runs of each delegated task, oldest first: tasks with the same title
 * are one task the parent tried again. A run after the first is "Retry 2",
 * "Retry 3"; a finished reply keeps one row per task, its latest run.
 */
export function taskRuns(delegated: readonly Delegated[]): { run: Delegated; retry: number }[] {
  const seen = new Map<string, number>();
  return delegated.map((run) => {
    const key = taskTitle(run).toLowerCase();
    const retry = (seen.get(key) ?? 0) + 1;
    seen.set(key, retry);
    return { run, retry };
  });
}

/** The latest run of each task with how often it was retried and the time across its runs. */
export function settledTasks(
  delegated: readonly Delegated[],
): { task: Delegated; retries: number; elapsedMs: number }[] {
  const byTitle = new Map<string, Delegated[]>();
  for (const run of delegated) {
    const key = taskTitle(run).toLowerCase();
    byTitle.set(key, [...(byTitle.get(key) ?? []), run]);
  }
  return [...byTitle.values()].map((runs) => {
    const last = runs.at(-1)!;
    const end = Math.max(...runs.map((run) => run.finishedAt ?? run.createdAt));
    return { task: last, retries: runs.length - 1, elapsedMs: end - runs[0]!.createdAt };
  });
}

/** "3 runs of 2 tasks", or "2 tasks" when none was retried. */
export function runsLabel(delegated: readonly Delegated[]): string {
  const tasks = new Set(delegated.map((run) => taskTitle(run).toLowerCase())).size;
  const noun = `${tasks} ${tasks === 1 ? "task" : "tasks"}`;
  return delegated.length > tasks ? `${delegated.length} runs of ${noun}` : noun;
}

/** Everything the delegated children reported together, for the reply's split usage line. */
export function delegatedUsage(delegated: readonly Delegated[]): NonNullable<Turn["usage"]> | undefined {
  const reported = delegated.flatMap((run) => (run.usage ? [run.usage] : []));
  if (reported.length === 0) return undefined;
  const costs = reported.flatMap((usage) => (usage.costUsd === undefined ? [] : [usage.costUsd]));
  return {
    inputTokens: reported.reduce((sum, usage) => sum + usage.inputTokens, 0),
    outputTokens: reported.reduce((sum, usage) => sum + usage.outputTokens, 0),
    ...(costs.length === reported.length && { costUsd: costs.reduce((sum, cost) => sum + cost, 0) }),
  };
}

/** Why a child stopped or failed, as a sentence: "Parent finished", "Sandbox blocked a write". */
export function endReason(error: string | undefined): string | undefined {
  const text = error?.replace(/^stopped:\s*/i, "").trim();
  return text ? text.charAt(0).toUpperCase() + text.slice(1) : undefined;
}
