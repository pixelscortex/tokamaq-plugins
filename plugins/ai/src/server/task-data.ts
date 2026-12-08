import { v, type DatabaseReader, type Doc, type Id, type QueryContext } from "@tokamaq/sdk";
import { api as chat } from "plugin:chat/server";
import { isSendersDevice } from "../shared/turn-shared";
import { activeTurnOf, internalMutation, internalQuery, type Model } from "./_functions";
import { taskWorkspace, who } from "./schema";
import { limitRefusal } from "./task-limits";

export type Task = Doc<Model, "tasks">;

async function taskInThread(db: DatabaseReader<Model>, threadId: string) {
  return db.query("tasks").withIndex("by_child", (q) => q.eq("childThreadId", threadId)).first();
}

export const childThread = internalQuery({
  args: { threadId: v.string() },
  handler: async ({ db }, { threadId }) => !!await taskInThread(db, threadId),
});

type Context = Pick<QueryContext<Model>, "auth" | "call" | "db" | "runQuery">;
type Refusal = { error: string };

async function parent(ctx: Context): Promise<Refusal | { turnId: Id<"turns">; threadId: Id<"threads">; access: "ask" | "full" }> {
  const threadId = ctx.call.threadId;
  if (!threadId) return { error: "Task tools need a running parent thread." } as const;
  if (await taskInThread(ctx.db, threadId)) return { error: "A child thread cannot use task tools." } as const;
  const turn = await activeTurnOf(ctx.db, threadId);
  if (!turn || turn.state !== "running" || turn.stoppingAt !== undefined || !isSendersDevice(turn, ctx.auth))
    return { error: "Task tools need a running turn on this device." } as const;
  const thread = await ctx.runQuery(chat.getThread, { threadId });
  if (!thread || thread.createdBy !== ctx.auth.user.id)
    return { error: "Only the person who started the parent thread can delegate from it." } as const;
  return { turnId: turn._id, threadId, access: turn.access } as const;
}

export const readParent = internalQuery({
  handler: parent,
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
    parentTurnId: v.id("turns"), agent: who, model: v.optional(v.string()), workspace: taskWorkspace, folder: v.string(),
  },
  async handler(ctx, { parentTurnId, ...input }): Promise<Refusal | { taskId: Id<"tasks"> }> {
    const current = await parent(ctx);
    if ("error" in current) return current;
    if (current.turnId !== parentTurnId) return { error: "The parent turn has ended." };
    if (input.workspace === "shared" && current.access !== "full")
      return { error: "Shared folders require Full access for the parent turn." };
    const tasks = await ctx.db.query("tasks").withIndex("by_parent", (q) => q.eq("parentTurnId", parentTurnId)).collect();
    const error = limitRefusal(tasks);
    if (error) return { error };
    const taskId = await ctx.db.insert("tasks", {
      ...input, owner: ctx.auth.user.id, parentThreadId: current.threadId, parentTurnId, access: current.access,
      depth: 1, state: "starting", createdAt: Date.now(),
    });
    return { taskId };
  },
});
