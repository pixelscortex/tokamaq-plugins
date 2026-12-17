import type { ArgsOf, DatabaseReader, DatabaseWriter, Id, MutationContext } from "@tokamaq/sdk";
import { api as chat } from "plugin:chat/server";
import { isActive, type Model, type Turn } from "./_functions";
import type { Task } from "./task-data";
import { markTurnStop } from "./stop-turn";
import { boundedError, taskIsOpen } from "./task-limits";

export async function childTask(db: DatabaseReader<Model>, turn: Pick<Turn, "_id" | "threadId">) {
  const task = await db.query("tasks").withIndex("by_child", (q) => q.eq("childThreadId", turn.threadId)).first();
  return task?.childTurnId === turn._id ? task : null;
}

export async function taskStarted(db: DatabaseWriter<Model>, turn: Turn) {
  const task = await childTask(db, turn);
  if (task?.state === "starting") await db.patch(task._id, { state: "running" });
}

export async function isWorktreeTask(db: DatabaseReader<Model>, turnId: Id<"turns">) {
  const turn = await db.get(turnId);
  return !!turn && (await childTask(db, turn))?.workspace === "worktree";
}

const summaryBytes = 8192;
const reservedReplyBytes = 1024;
const encoder = new TextEncoder();

function boundedText(value: string, limit: number) {
  const bytes = encoder.encode(value);
  return bytes.length <= limit ? value : new TextDecoder().decode(bytes.subarray(0, limit), { stream: true });
}

function finalText(value: string, limit: number) {
  const bytes = encoder.encode(value);
  if (bytes.length <= limit) return value;
  const marker = "…\n";
  let start = bytes.length - limit + encoder.encode(marker).length;
  while (start < bytes.length && (bytes[start]! & 0xc0) === 0x80) start++;
  return start < bytes.length ? marker + new TextDecoder().decode(bytes.subarray(start)) : "";
}

function taskSummary(text?: string, branch?: string, paths?: string[]) {
  const details = boundedText([
    branch && `Branch: ${branch}. Parent's uncommitted changes are not included.`,
    paths && (paths.length
      ? `Changed files:\n${paths.slice(0, 50).map((path) => JSON.stringify(path.slice(0, 512))).join("\n")}`
      : "Changed files: none."),
  ].filter(Boolean).join("\n\n"), text ? summaryBytes - reservedReplyBytes - 2 : summaryBytes);
  const remaining = summaryBytes - (details ? encoder.encode(details).length + 2 : 0);
  const reply = remaining > 0 && text ? finalText(text, remaining) : "";
  return [reply, details].filter(Boolean).join("\n\n");
}

export async function taskEnded(
  db: DatabaseWriter<Model>, turn: Turn, state: "done" | "stopped" | "failed" | "interrupted",
  error?: string, paths?: string[],
) {
  const task = await childTask(db, turn);
  if (!task || (!taskIsOpen(task) && task.state !== "stopped")) return;
  const summary = taskSummary(turn.text, task.branch, paths);
  await db.patch(task._id, {
    state: task.state === "stopped" ? "stopped" : state === "interrupted" ? "failed" : state,
    ...(summary && { summary }),
    ...(error && !task.error && { error: boundedError(error) }),
    ...(turn.usage && { usage: turn.usage }),
    finishedAt: task.finishedAt ?? Date.now(),
  });
}


type Context = MutationContext<Model>;

async function settleStopped(db: DatabaseWriter<Model>, task: Task, reason: string) {
  const ending = { state: "stopped" as const, error: boundedError(reason), finishedAt: Date.now() };
  await db.patch(task._id, ending);
  return { ...task, ...ending };
}

export async function stopTask(
  ctx: Context, task: Task, parentTurnId: Id<"turns">, reason: string, by: { id: string; name: string },
) {
  if (task.parentTurnId !== parentTurnId || !taskIsOpen(task)) return task;
  const turn = task.childTurnId ? await ctx.db.get(task.childTurnId) : null;
  if (turn && turn.threadId === task.childThreadId && turn.sender.id === task.owner) {
    if (turn.state === "queued") {
      await ctx.use(chat).stopTaskPrompt({
        parentThreadId: task.parentThreadId as ArgsOf<typeof chat.stopTaskPrompt>["parentThreadId"],
        messageId: turn.messageId as ArgsOf<typeof chat.stopTaskPrompt>["messageId"],
      });
      await ctx.db.patch(turn._id, { state: "stopped", finishedAt: Date.now() });
    } else if (isActive(turn)) await markTurnStop(ctx, turn, by);
  }
  return settleStopped(ctx.db, task, reason);
}

export async function childThreadDeleted(ctx: Context, threadId: string) {
  const task = await ctx.db.query("tasks").withIndex("by_child", (q) => q.eq("childThreadId", threadId)).first();
  if (task && taskIsOpen(task)) await settleStopped(ctx.db, task, "stopped: child thread deleted");
}

function stopReason(state: Turn["state"]) {
  switch (state) {
    case "done": return "stopped: parent finished";
    case "failed": return "stopped: parent failed";
    case "interrupted": return "stopped: parent was interrupted";
    default: return "stopped: parent stopped";
  }
}

export async function stopParentTasks(ctx: Context, parent: Turn, state: Turn["state"], by: { id: string; name: string } = parent.sender) {
  const tasks = await ctx.db.query("tasks").withIndex("by_parent", (q) => q.eq("parentTurnId", parent._id)).collect();
  for (const task of tasks) await stopTask(ctx, task, parent._id, stopReason(state), by);
}

const ATTACH_TIMEOUT_MS = 120_000;

export async function reconcileTasks(ctx: Context) {
  const now = Date.now();
  for (const state of ["starting", "running"] as const) {
    const tasks = await ctx.db.query("tasks").withIndex("by_state", (q) => q.eq("state", state)).collect();
    for (const task of tasks) {
      const parent = await ctx.db.get(task.parentTurnId);
      if (parent && isActive(parent) && parent.stoppingAt === undefined) {
        if (task.state === "starting" && !task.childThreadId && !task.childTurnId) {
          if (now - task.createdAt >= ATTACH_TIMEOUT_MS) {
            await ctx.db.patch(task._id, { state: "failed", error: "Could not start the child.", finishedAt: now });
          }
          continue;
        }
        const child = task.childTurnId ? await ctx.db.get(task.childTurnId) : null;
        if (!child || child.threadId !== task.childThreadId || child.sender.id !== task.owner) await settleStopped(ctx.db, task, "stopped: child turn no longer exists");
        else if (child.state === "done" || child.state === "failed" || child.state === "interrupted" || child.state === "stopped")
          await taskEnded(ctx.db, child, child.state, child.error);
        continue;
      }
      await stopTask(ctx, task, task.parentTurnId, parent ? stopReason(parent.state) : "stopped: parent turn no longer exists",
        parent?.stoppedBy ?? parent?.sender ?? { id: task.owner, name: "Tokamaq" });
    }
  }
}
