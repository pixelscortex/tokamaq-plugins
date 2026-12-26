import type { DatabaseReader, Doc, Id } from "@tokamaq/sdk";
import { isActive, type Model, type Turn } from "./_functions";
import { taskIsOpen } from "./task-limits";

/**
 * The extra facts `turns:replies` sends for each reply so the turn's work can
 * be drawn without opening anything: a short tail of the live thinking, the
 * last few steps while the turn runs, and one row per delegated task. Every
 * read here is bounded: at most four tasks per turn (`limitRefusal`), a few
 * step rows per running turn or child, and point reads for child turns.
 * Finished turns read none of the live parts.
 */

/** How much of the live thinking a reply shows under its live head: about two lines. */
export const THINKING_TAIL_CHARS = 320;
/** How far back from the end the headline ("**Writing the brief**") is looked for. */
const HEADLINE_WINDOW = 4096;
/** Finished steps shown above the live head while a turn runs. */
const RECENT_STEPS = 3;
/** A running child's last steps, peeked inside its Delegated row. */
const CHILD_PEEK = 2;
/** The first line of a child's summary, for a finished Delegated row. */
const SUMMARY_LINE_CHARS = 160;

type Step = Doc<Model, "steps">;
type Task = Doc<Model, "tasks">;

/**
 * The end of the thinking, cut at a word so the preview never starts mid-word,
 * and the latest Markdown headline the agent wrote ("**Writing the brief for
 * Codex**"), which agents put at the top of each thought. Both only while the
 * turn runs and its latest output is thinking; a finished turn reads its
 * thinking through `turns:thinking` when opened.
 */
export function thinkingPreview(turn: Pick<Turn, "thinking" | "state" | "lastOutput">): {
  thinkingTail?: string;
  thinkingHeadline?: string;
} {
  const text = turn.thinking;
  if (!text || !isActive(turn) || turn.lastOutput !== "thinking") return {};
  const window = text.slice(-HEADLINE_WINDOW);
  const headings = [...window.matchAll(/\*\*([^*\n]{2,120})\*\*/g)];
  const headline = headings.at(-1)?.[1]?.trim();
  // The text after the headline is the thought in progress; the headline itself is shown in the live head.
  const after = headings.length
    ? window.slice((headings.at(-1)!.index ?? 0) + headings.at(-1)![0].length)
    : window;
  const body = after.replace(/\s+/g, " ").trim();
  let tail = body;
  if (body.length > THINKING_TAIL_CHARS) {
    const start = body.length - THINKING_TAIL_CHARS;
    tail = body.slice(start);
    // Cut inside a word: drop its end, so the preview begins at a whole word.
    if (body[start - 1] !== " " && tail[0] !== " ") {
      const space = tail.indexOf(" ");
      if (space >= 0 && space < 40) tail = tail.slice(space);
    }
    tail = `… ${tail.trimStart()}`;
  }
  return { ...(tail && { thinkingTail: tail }), ...(headline && { thinkingHeadline: headline }) };
}

/** A step as a reply row draws it, without a helper's answer. */
function stepRow({ text: _text, ...step }: Step) {
  return step;
}

/**
 * The last tool steps of a running turn, oldest first. The parent's own rows
 * leave out a running step, since its live head already shows it; a child's
 * peek keeps it, as the step the child is on. `from` leaves out steps before a steer.
 */
export async function recentSteps(
  db: DatabaseReader<Model>,
  turnId: Id<"turns">,
  { count = RECENT_STEPS, running = false, from = 0 }: { count?: number; running?: boolean; from?: number } = {},
) {
  const rows = await db
    .query("steps")
    .withIndex("by_turnId_type_n", (q) => q.eq("turnId", turnId).eq("type", "tool").gte("n", from))
    .order("desc")
    .take(count + 2);
  return rows
    .filter((step) => running || step.state !== "running")
    .slice(0, count)
    .reverse()
    .map(stepRow);
}

/** The first line of a child's summary, cut at a word. */
function firstLine(text: string | undefined): string | undefined {
  const line = text
    ?.split("\n")
    .find((part) => part.trim())
    ?.trim();
  if (!line) return undefined;
  if (line.length <= SUMMARY_LINE_CHARS) return line;
  const cut = line.slice(0, SUMMARY_LINE_CHARS);
  const space = cut.lastIndexOf(" ");
  return `${space > SUMMARY_LINE_CHARS / 2 ? cut.slice(0, space) : cut}…`;
}

/**
 * One row per task the turn delegated, in the order they were started: the
 * child's agent and model, title, state and times, its failure or the first
 * line of its answer, and its usage. While a child runs, its own turn adds the
 * step it is on, its live usage and (while the parent runs) its last two steps.
 */
export async function delegatedRows(db: DatabaseReader<Model>, parent: Turn) {
  const tasks = await db
    .query("tasks")
    .withIndex("by_parent", (q) => q.eq("parentTurnId", parent._id))
    .collect();
  tasks.sort((a, b) => a.createdAt - b.createdAt);
  return Promise.all(tasks.map((task) => delegatedRow(db, task, isActive(parent))));
}

async function delegatedRow(db: DatabaseReader<Model>, task: Task, parentActive: boolean) {
  const {
    _id,
    childThreadId,
    state,
    agent,
    usage,
    model,
    modelName,
    title,
    error,
    summary,
    createdAt,
    finishedAt,
  } = task;
  const row = {
    _id,
    type: "helper" as const,
    state,
    agent,
    createdAt,
    ...(childThreadId && { childThreadId: childThreadId as Id<"threads"> }),
    ...(usage && { usage }),
    ...(model && { model }),
    ...(modelName && { modelName }),
    ...(title && { title }),
    ...(error && { error }),
    ...(finishedAt !== undefined && { finishedAt }),
    ...(firstLine(summary) && { summaryLine: firstLine(summary) }),
  };
  return { ...row, ...(await liveChild(db, task, parentActive)) };
}

/** What a running child's own turn adds to its row; nothing once the task has ended. */
async function liveChild(
  db: DatabaseReader<Model>,
  task: Task,
  parentActive: boolean,
): Promise<{
  usage?: Turn["usage"];
  modelName?: string;
  current?: Turn["current"];
  needsYou?: true;
  peek?: Awaited<ReturnType<typeof recentSteps>>;
}> {
  if (!taskIsOpen(task) || !task.childTurnId) return {};
  const child = await db.get(task.childTurnId);
  if (!child || child.threadId !== task.childThreadId) return {};
  const peek = parentActive ? await recentSteps(db, child._id, { count: CHILD_PEEK, running: true }) : [];
  return {
    ...(child.usage && { usage: child.usage }),
    ...(child.modelName && !task.modelName && { modelName: child.modelName }),
    ...(child.current && { current: child.current }),
    ...(child.state === "waiting" && { needsYou: true as const }),
    ...(peek.length > 0 && { peek }),
  };
}
