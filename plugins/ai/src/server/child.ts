import { v, type ArgsOf, type QueryContext } from "@tokamaq/sdk";
import { api as chat } from "plugin:chat/server";
import { isSendersDevice } from "../shared/turn-shared";
import { activeTurnOf, isActive, mutation, query, type Model } from "./_functions";
import { childTask } from "./task-lifecycle";
import { delegator } from "./task-limits";

async function current(ctx: Pick<QueryContext<Model>, "db" | "auth" | "call">) {
  const threadId = ctx.call.threadId;
  if (!threadId) return;
  const turn = await activeTurnOf(ctx.db, threadId);
  if (!turn || turn.state !== "running" || turn.stoppingAt !== undefined || !isSendersDevice(turn, ctx.auth)) return;
  const task = await childTask(ctx.db, turn);
  if (!task || task.state !== "running" || task.owner !== ctx.auth.user.id) return;
  const parent = await ctx.db.get(task.parentTurnId);
  if (!parent || !isActive(parent) || parent.stoppingAt !== undefined || parent.threadId !== task.parentThreadId) return;
  return { task, parent };
}

const unavailable = { error: "This turn has no active parent task." };

export const context = query({
  description: "Recover your delegated task, parent agent, thread and workspace after context loss.",
  async handler(ctx) {
    const active = await current(ctx);
    if (!active) return unavailable;
    const { task, parent } = active;
    return {
      taskId: task._id, parent: delegator(parent), parentThreadId: parent.threadId,
      threadId: task.childThreadId, workspace: task.workspace,
      ...(task.branch && { branch: task.branch }),
      ...(task.title && { title: task.title }),
    };
  },
});

export const parentMessages = query({
  description: "Read your direct parent thread’s sent text, including during follow-ups after the delegated task ends. Returns up to eight recent messages or numbered message parts in chronological order. Pass nextOffset as offset for older messages.",
  args: { offset: v.optional(v.number()) },
  async handler(ctx, { offset = 0 }) {
    const denied = { error: "This thread has no accessible parent." };
    if (!ctx.call.threadId) return denied;
    const child = await ctx.runQuery(chat.getThread, {
      threadId: ctx.call.threadId as string as ArgsOf<typeof chat.getThread>["threadId"],
    });
    if (!child?.parentThreadId || child.createdBy !== ctx.auth.user.id) return denied;
    const parent = await ctx.runQuery(chat.getThread, { threadId: child.parentThreadId });
    if (!parent || parent.createdBy !== ctx.auth.user.id) return denied;
    if (!Number.isSafeInteger(offset) || offset < 0) return { error: "Use a non-negative whole message offset." };
    const history = await ctx.runQuery(chat.historyBefore, {
      threadId: child.parentThreadId,
    });
    const parts = history.flatMap(({ role, name, text }) => {
      const chunks = text.match(/.{1,4096}/gsu) ?? [];
      return chunks.map((chunk, index) => ({
        role, name, text: chunk,
        ...(chunks.length > 1 && { part: index + 1, totalParts: chunks.length }),
      }));
    });
    const end = Math.max(0, parts.length - offset);
    const start = Math.max(0, end - 8);
    return { messages: parts.slice(start, end), ...(start > 0 && { nextOffset: parts.length - start }) };
  },
});

export const report = mutation({
  description: "Send a short progress update or blocker to your parent agent through task status. This does not end the task.",
  args: { message: v.string() },
  async handler(ctx, { message }) {
    const active = await current(ctx);
    if (!active) return unavailable;
    const text = message.trim();
    if (!text) return { error: "Give the parent a message." };
    const reports = [...(active.task.reports ?? []), text];
    if (new TextEncoder().encode(JSON.stringify(reports)).length > 8192)
      return { error: "Task updates exceed 8 KiB. Include remaining details in your final answer." };
    await ctx.db.patch(active.task._id, { reports });
    return { state: "recorded", number: reports.length };
  },
});
