import { v } from "@tokamaq/sdk";
import { mutation, query } from "./_functions";
import { queueMessage } from "./turns";
import { reconcileTasks } from "./task-lifecycle";

export const access = mutation({
  args: { turnId: v.id("turns") },
  async handler(ctx, { turnId }) {
    await ctx.db.patch(turnId, { access: "ask" });
  },
});

export const orphan = mutation({
  args: { taskId: v.id("tasks"), missing: v.boolean() },
  async handler(ctx, { taskId, missing }) {
    const task = await ctx.db.get(taskId);
    if (!task?.childTurnId) throw new Error("Missing test child");
    if (missing) await ctx.db.delete(task.childTurnId);
    else await ctx.db.patch(task.childTurnId, { state: "failed", error: "Test child ended." });
    await reconcileTasks(ctx);
  },
});

export const seedQueued = mutation({
  args: { parentTurnId: v.id("turns"), messageId: v.string(), childThreadId: v.string(), folder: v.string() },
  async handler(ctx, { parentTurnId, messageId, childThreadId, folder }) {
    const parent = await ctx.db.get(parentTurnId);
    if (!parent || parent.state !== "running") throw new Error("Missing test parent");
    const { turnId: childTurnId } = await queueMessage(ctx, childThreadId, messageId, {
      agent: parent.agent, model: parent.model, access: parent.access,
    }, Date.now());
    await ctx.db.insert("tasks", {
      parentTurnId, parentThreadId: parent.threadId, childThreadId, childTurnId, owner: parent.sender.id,
      workspace: "shared", folder, access: parent.access, agent: parent.agent, depth: 1, state: "starting",
      createdAt: Date.now(),
    });
    return childTurnId;
  },
});


export const task = query({
  args: { taskId: v.id("tasks") },
  handler: ({ db }, { taskId }) => db.get(taskId),
});
