import type { DatabaseReader, DatabaseWriter, Id } from "@tokamaq/sdk";
import type { Model, Turn } from "./_functions";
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
  if (!task || !taskIsOpen(task)) return;
  const summary = [
    turn.text && boundedText(turn.text),
    task.branch && `Branch: ${task.branch}. Parent's uncommitted changes are not included.`,
    paths && (paths.length
      ? `Changed files:\n${paths.slice(0, 50).map((path) => JSON.stringify(path.slice(0, 512))).join("\n")}`
      : "Changed files: none."),
  ].filter(Boolean).join("\n\n");
  await db.patch(task._id, {
    state: state === "interrupted" ? "failed" : state,
    ...(summary && { summary }),
    ...(error && { error }),
    ...(turn.usage && { usage: turn.usage }),
    finishedAt: Date.now(),
  });
}
