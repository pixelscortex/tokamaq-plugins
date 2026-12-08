import { action, v, type CallerActionContext, type Id } from "@tokamaq/sdk";
import { agent } from "../contracts";
import { offered } from "../shared/offered";
import { setupReason } from "../shared/turn-shared";
import { api } from "./_generated/api";
import { internal } from "./_generated/internal";
import { infoOf } from "./agents";
import { taskWorkspace } from "./schema";
import type { Task } from "./task-data";
import { promptRefusal, taskIsOpen, TASK_WAIT_MS } from "./task-limits";

function result(task: Task) {
  const { _id: taskId, childThreadId, state, summary, error, folder, branch } = task;
  return { taskId, state, folder, ...(childThreadId && { childThreadId }), ...(summary && { summary }),
    ...(error && { error }), ...(branch && { branch }) };
}

function refused(error: string) {
  return { state: "refused" as const, error };
}

async function waitForTask(ctx: CallerActionContext, taskId: Id<"tasks">, waitMs: number) {
  const deadline = Date.now() + waitMs;
  for (;;) {
    const current = await ctx.runQuery(internal["task-data"].readOwned, { taskId });
    if ("error" in current) return refused(current.error);
    if (!taskIsOpen(current.task) || ctx.signal.aborted || Date.now() >= deadline) return result(current.task);
    await new Promise<void>((resolve) => setTimeout(resolve, Math.min(250, deadline - Date.now())));
  }
}

export const delegate = action({
  on: "caller",
  description: "Start a child agent on a task. Wait for any results you need: when your turn ends, unfinished children stop.",
  args: {
    agent: v.string(), model: v.optional(v.string()), prompt: v.string(),
    workspace: v.optional(taskWorkspace), wait: v.optional(v.boolean()),
  },
  async handler(ctx, input) {
    const error = promptRefusal(input.prompt);
    if (error) return refused(error);
    const parent = await ctx.runQuery(internal["task-data"].readParent, {});
    if ("error" in parent) return refused(parent.error);
    if (input.workspace === "shared" && parent.access !== "full")
      return refused("Shared folders require Full access for the parent turn.");
    const provider = await agent.get(input.agent, ctx);
    if (!provider) return refused("That agent is not installed.");
    const info = await infoOf(provider, true, undefined, Date.now() + 30_000);
    if (setupReason(provider.name, info, false)) return refused(`${provider.name} is not ready to run.`);
    const selected = offered(info, { ...(input.model !== undefined && { model: input.model }) });
    if (input.model !== undefined && selected.model?.id !== input.model)
      return refused("That model is not offered by this agent.");
    return refused("Child turn launch is unavailable.");
  },
});

export const status = action({
  on: "caller",
  description: "Read a task from your turn. Optionally wait up to four minutes for its result.",
  args: { taskId: v.id("tasks"), waitMs: v.optional(v.number()) },
  handler: (ctx, { taskId, waitMs = 0 }) => waitForTask(ctx, taskId, Math.max(0, Math.min(TASK_WAIT_MS, waitMs))),
});

export const cancel = action({
  on: "caller",
  description: "Stop a child task started by your turn. Its thread and files are kept.",
  args: { taskId: v.id("tasks") },
  async handler(ctx, { taskId }) {
    const current = await ctx.runQuery(internal["task-data"].readOwned, { taskId });
    if ("error" in current) return refused(current.error);
    if (current.task.childTurnId && taskIsOpen(current.task)) {
      const turnId = current.task.childTurnId;
      try {
        await ctx.runMutation(api.turns.requestStop, { turnId });
      } catch {
        await ctx.runMutation(api.turns.cancelQueued, { turnId }).catch(() => undefined);
      }
    }
    return result(current.task);
  },
});
