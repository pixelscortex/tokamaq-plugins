import { createApi, pluginOnly, v, type ArgsOf, type DatabaseReader, type Doc, type Id, type FunctionReference, type QueryContext } from "@tokamaq/sdk";
import { api as chat } from "plugin:chat/server";
import { isSendersDevice } from "../shared/turn-shared";
import { activeTurnOf, isActive, internalMutation, internalQuery, query, type Model } from "./_functions";
import { taskWorkspace, who } from "./schema";
import { boundedError, limitRefusal, taskIsOpen } from "./task-limits";

import { agentSettings, queueMessage } from "./turns";
import { isWorktreeTask, stopTask } from "./task-lifecycle";
import { requireFolder } from "./folder-access";

export type Task = Doc<Model, "tasks">;

function chatThread(id: string) {
  return id as ArgsOf<typeof chat.getThread>["threadId"];
}

function chatMessage(id: string) {
  return id as ArgsOf<typeof chat.readPrompt>["messageId"];
}

async function taskInThread(db: DatabaseReader<Model>, threadId: string) {
  return db.query("tasks").withIndex("by_child", (q) => q.eq("childThreadId", threadId)).first();
}

export const isChild = pluginOnly(query({
  async handler(ctx) {
    const threadId = ctx.call.threadId;
    if (!threadId) return false;
    return !!(await ctx.runQuery(chat.getThread, { threadId: chatThread(threadId) }))?.parentThreadId;
  },
}));

const mcp = createApi<{ sessions: {
  taskSession: FunctionReference<"query", { turnId: string }, boolean>;
} }>("mcp");

type Context = Pick<QueryContext<Model>, "auth" | "call" | "db" | "runQuery">;
type Refusal = { error: string };

async function parent(ctx: Context): Promise<Refusal | { turnId: Id<"turns">; threadId: Id<"threads">; access: "ask" | "full"; folder: string }> {
  const threadId = ctx.call.threadId;
  if (!threadId) return { error: "Task tools need a running parent thread." } as const;
  if (await taskInThread(ctx.db, threadId)) return { error: "A child thread cannot use task tools." } as const;
  const turn = await activeTurnOf(ctx.db, threadId);
  if (!turn || turn.state !== "running" || turn.stoppingAt !== undefined || !isSendersDevice(turn, ctx.auth))
    return { error: "Task tools need a running turn on this device." } as const;
  const thread = await ctx.runQuery(chat.getThread, { threadId: chatThread(threadId) });
  if (!thread || thread.createdBy !== ctx.auth.user.id)
    return { error: "Only the person who started the parent thread can delegate from it." } as const;
  if (thread.parentThreadId) return { error: "A child thread cannot use task tools." };
  const noSession = { error: "Task tools need an MCP session with all three delegation tools enabled." };
  try {
    if (!await ctx.runQuery(mcp.sessions.taskSession, { turnId: turn._id })) return noSession;
  } catch {
    return noSession;
  }
  const folder = await ctx.runQuery(chat.deviceFolder, { threadId: chatThread(threadId) });
  if (!folder) return { error: "The parent thread has no folder on this device." };
  return { turnId: turn._id, threadId, access: turn.access, folder };
}

export const readParent = internalQuery({
  handler: parent,
});

export const listForParent = internalQuery({
  async handler(ctx) {
    const owner = await parent(ctx);
    if ("error" in owner) return [];
    const rows = await ctx.db
      .query("tasks")
      .withIndex("by_parent", (q) => q.eq("parentTurnId", owner.turnId))
      .collect();
    return rows.filter(taskIsOpen);
  },
});

export const readOwned = internalQuery({
  args: { taskId: v.id("tasks") },
  async handler(ctx, { taskId }): Promise<Refusal | { task: Task }> {
    const current = await parent(ctx);
    if ("error" in current) return current;
    const task = await ctx.db.get(taskId);
    return task?.parentTurnId === current.turnId && task.owner === ctx.auth.user.id
      ? { task } : { error: "That task does not belong to this turn." };
  },
});

export const reserve = internalMutation({
  args: {
    parentTurnId: v.id("turns"), agent: who, model: v.optional(v.string()), workspace: taskWorkspace,
  },
  async handler(ctx, { parentTurnId, ...input }): Promise<Refusal | { taskId: Id<"tasks"> }> {
    const current = await parent(ctx);
    if ("error" in current) return current;
    if (current.turnId !== parentTurnId) return { error: "The parent turn has ended." };
    if (input.workspace === "shared" && current.access !== "full")
      return { error: "Shared folders require Full access for the parent turn." };
    const tasks = await ctx.db.query("tasks").withIndex("by_parent", (q) => q.eq("parentTurnId", parentTurnId)).collect();
    const slots = await Promise.all(tasks.map(async (task) => {
      if (task.state !== "stopped" || !task.childTurnId) return task;
      const child = await ctx.db.get(task.childTurnId);
      return child && isActive(child) ? { state: "running" } : task;
    }));
    const error = limitRefusal(slots);
    if (error) return { error };
    const taskId = await ctx.db.insert("tasks", {
      ...input, folder: current.folder, owner: ctx.auth.user.id, parentThreadId: current.threadId, parentTurnId, access: current.access,
      depth: 1, state: "starting", createdAt: Date.now(),
    });
    return { taskId };
  },
});


export const attach = internalMutation({
  args: {
    taskId: v.id("tasks"), childThreadId: v.string(), messageId: v.string(),
    folder: v.string(), branch: v.optional(v.string()), error: v.optional(v.string()), ...agentSettings,
  },
  async handler(ctx, { taskId, childThreadId, messageId, folder, branch, error, ...settings }) {
    const task = await ctx.db.get(taskId);
    if (!task || task.owner !== ctx.auth.user.id || task.parentThreadId !== ctx.call.threadId || task.childThreadId)
      throw new Error("Cannot attach a child to this task.");
    const child = await ctx.runQuery(chat.getThread, { threadId: chatThread(childThreadId) });
    const message = await ctx.runQuery(chat.readPrompt, { messageId: chatMessage(messageId) });
    if (child?.parentThreadId !== task.parentThreadId || child.createdBy !== task.owner ||
        message?.threadId !== childThreadId || message.authorId !== task.owner || message.status !== "queued")
      throw new Error("That message is not this task's first prompt.");
    if (!taskIsOpen(task)) {
      await ctx.runMutation(chat.deliverMessage, { messageId: chatMessage(messageId), stopped: true });
      const link = { childThreadId, folder, ...(branch && { branch }) };
      await ctx.db.patch(taskId, link);
      return { ...task, ...link };
    }

    const current = await parent(ctx);
    const stopped = "error" in current || current.turnId !== task.parentTurnId;
    const access = task.access === "full" && settings.access === "full" && !("error" in current) &&
      current.access === "full" ? "full" as const : "ask" as const;
    const downgraded = !stopped && task.workspace === "shared" && access !== "full";
    if (downgraded) error = "Shared folders require Full access for the parent turn.";
    if (error !== undefined) error = boundedError(error);
    const link = { childThreadId, folder, access, ...(branch && { branch }) };
    if (stopped || error) {
      await ctx.runMutation(chat.deliverMessage, { messageId: chatMessage(messageId), ...(stopped || downgraded ? { stopped: true } : { error }) });
      const outcome = stopped
        ? { state: "stopped" as const, error: task.error ?? "stopped: parent ended" }
        : { state: "failed" as const, error };
      const finishedAt = task.finishedAt ?? Date.now();
      await ctx.db.patch(taskId, { ...link, ...outcome, finishedAt });
      return { ...task, ...link, ...outcome, finishedAt };
    }
    await requireFolder(ctx, childThreadId);
    const { turnId: childTurnId } = await queueMessage(ctx, childThreadId, messageId, {
      ...settings, agent: task.agent, access,
    }, message.createdAt);
    await ctx.db.patch(taskId, { ...link, childTurnId });
    return { ...task, ...link, childTurnId };
  },
});

export const failedToCreate = internalMutation({
  args: { taskId: v.id("tasks"), error: v.string() },
  async handler(ctx, { taskId, error }) {
    const task = await ctx.db.get(taskId);
    if (!task || task.parentThreadId !== ctx.call.threadId || task.owner !== ctx.auth.user.id)
      throw new Error("That task does not belong to this thread.");
    if (!taskIsOpen(task)) return task;
    const outcome = { state: "failed" as const, error: boundedError(error), finishedAt: Date.now() };
    await ctx.db.patch(taskId, outcome);
    return { ...task, ...outcome };
  },
});

export const hasWorktree = internalQuery({
  args: { turnId: v.id("turns") },
  handler: ({ db }, { turnId }) => isWorktreeTask(db, turnId),
});

export const cancelOwned = internalMutation({
  args: { taskId: v.id("tasks") },
  async handler(ctx, { taskId }): Promise<Refusal | { task: Task }> {
    const current = await parent(ctx);
    if ("error" in current) return current;
    const task = await ctx.db.get(taskId);
    if (task?.parentTurnId !== current.turnId || task.owner !== ctx.auth.user.id)
      return { error: "That task does not belong to this turn." };
    return { task: await stopTask(ctx, task, current.turnId, "stopped: parent cancelled", ctx.auth.user) };
  },
});
