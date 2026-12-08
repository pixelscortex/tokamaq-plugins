import type { DatabaseReader, DatabaseWriter, Id, MutationContext } from "@tokamaq/sdk";
import { isActive, type Model, type Turn } from "./_functions";
import type { Task } from "./task-data";
import { cancelQueuedTurn, markTurnStop } from "./stop-turn";
import { taskIsOpen } from "./task-limits";

async function childTask(db: DatabaseReader<Model>, turn: Pick<Turn, "_id" | "threadId">) {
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

function boundedText(value: string) {
  const bytes = new TextEncoder().encode(value);
  return bytes.length <= 8192 ? value : new TextDecoder().decode(bytes.subarray(0, 8192)).replace(/\uFFFD$/, "");
}

export async function taskEnded(
  db: DatabaseWriter<Model>, turn: Turn, state: "done" | "stopped" | "failed" | "interrupted",
  error?: string, paths?: string[],
) {
  const task = await childTask(db, turn);
  if (!task || (!taskIsOpen(task) && task.state !== "stopped")) return;
  const summary = [
    turn.text && boundedText(turn.text),
    task.branch && `Branch: ${task.branch}. Parent's uncommitted changes are not included.`,
    paths && (paths.length
      ? `Changed files:\n${paths.slice(0, 50).map((path) => JSON.stringify(path.slice(0, 512))).join("\n")}`
      : "Changed files: none."),
  ].filter(Boolean).join("\n\n");
  await db.patch(task._id, {
    state: task.state === "stopped" ? "stopped" : state === "interrupted" ? "failed" : state,
    ...(summary && { summary }),
    ...(error && !task.error && { error }),
    ...(turn.usage && { usage: turn.usage }),
    finishedAt: task.finishedAt ?? Date.now(),
  });
}


type Context = MutationContext<Model>;

export async function stopTask(ctx: Context, task: Task, reason: string, by: { id: string; name: string }) {
  if (!taskIsOpen(task)) return task;
  const turn = task.childTurnId ? await ctx.db.get(task.childTurnId) : null;
  if (turn?.state === "queued") await cancelQueuedTurn(ctx, turn);
  else if (turn && isActive(turn)) await markTurnStop(ctx, turn, { id: by.id, name: by.name });
  const ending = { state: "stopped" as const, error: reason, finishedAt: Date.now() };
  await ctx.db.patch(task._id, ending);
  return { ...task, ...ending };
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
  for (const task of tasks) await stopTask(ctx, task, stopReason(state), by);
}

export async function reconcileTasks(ctx: Context) {
  for (const state of ["starting", "running"] as const) {
    const tasks = await ctx.db.query("tasks").withIndex("by_state", (q) => q.eq("state", state)).collect();
    for (const task of tasks) {
      const parent = await ctx.db.get(task.parentTurnId);
      if (parent && isActive(parent) && parent.stoppingAt === undefined) continue;
      await stopTask(ctx, task, parent ? stopReason(parent.state) : "stopped: parent turn no longer exists",
        parent?.stoppedBy ?? parent?.sender ?? { id: task.owner, name: "Tokamaq" });
    }
  }
}
