import { action, isFailure, v, type CallerActionContext, type Id } from "@tokamaq/sdk";
import { api as chat } from "plugin:chat/server";
import { offered } from "../shared/offered";
import { setupReason } from "../shared/turn-shared";
import { api } from "./_generated/api";
import { internal } from "./_generated/internal";
import { taskWorkspace } from "./schema";
import type { Task } from "./task-data";
import { promptRefusal, taskIsOpen, TASK_WAIT_MS, workspaceRefusal, taskWait } from "./task-limits";

import { code } from "./task-code";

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

export const capabilities = action({
  on: "caller",
  description: "List the agents and models available to delegate to in this thread right now, plus any currently running delegated tasks.",
  args: {},
  async handler(ctx) {
    const parent = await ctx.runQuery(internal["task-data"].readParent, {});
    if ("error" in parent) return refused(parent.error);
    const listed = await ctx.runAction(api.agents.list, {
      windowId: "tasks",
      threadId: parent.threadId,
      preferRemembered: true,
    });
    const available = isFailure(listed) ? [] : listed;
    const running = await ctx.runQuery(internal["task-data"].listForParent, {});
    return {
      agents: available.map((entry) => {
        const reason = setupReason(entry.name, entry.info, false);
        return {
          id: entry.id,
          name: entry.name,
          ready: !reason,
          ...(reason ? { reason } : {}),
          models: entry.info.models.map(({ id, name, efforts }) => ({ id, name, efforts })),
          ...(entry.info.modes.length ? { modes: entry.info.modes } : {}),
          ...(entry.info.speeds.length ? { speeds: entry.info.speeds } : {}),
        };
      }),
      runningTasks: running.map((task) => ({
        taskId: task._id,
        agent: task.agent,
        ...(task.model ? { model: task.model } : {}),
        state: task.state,
        folder: task.folder,
        ...(task.branch ? { branch: task.branch } : {}),
      })),
    };
  },
});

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
    const listed = await ctx.runAction(api.agents.list, {
      windowId: "tasks",
      threadId: parent.threadId,
      agentId: input.agent,
      preferRemembered: true,
    });
    if (isFailure(listed)) return refused("Could not inspect available agents.");
    const provider = listed.find((entry) => entry.id === input.agent);
    if (!provider) return refused("That agent is not available in this thread.");
    const info = provider.info;
    if (setupReason(provider.name, info, false)) return refused(`${provider.name} is not ready to run.`);
    const preferred = input.model ?? await ctx.runQuery(internal.choices.rememberedModel, { agentId: provider.id });
    const selected = offered(info, preferred === null ? {} : { model: preferred });
    if (input.model !== undefined && selected.model?.id !== input.model)
      return refused("That model is not offered by this agent.");
    let repo: object | null = null;
    if (input.workspace !== "shared") {
      try {
        const inspected = await ctx.runAction(code.worktrees.inspect, { folder: parent.folder });
        if (isFailure(inspected)) return refused(`The Code plugin could not inspect the parent folder: ${inspected.data.reason}`);
        repo = inspected;
      } catch {
        return refused("The Code plugin is needed to choose or create a worktree. Choose a shared folder explicitly when using Full access.");
      }
    }
    const workspace = input.workspace ?? (repo ? "worktree" : "shared");
    const refusedWorkspace = workspaceRefusal(workspace, parent.access, repo !== null);
    if (refusedWorkspace) return refused(refusedWorkspace);
    const model = selected.model?.id ?? "default";
    const childAgent = { id: provider.id, name: provider.name };
    const reservation = await ctx.runMutation(internal["task-data"].reserve, {
      parentTurnId: parent.turnId, agent: childAgent, model, workspace,
    });
    if ("error" in reservation) return refused(reservation.error);
    const taskId = reservation.taskId;
    const text = input.prompt;
    let task;
    try {
      const child = workspace === "worktree"
        ? await ctx.runAction(code.worktrees.startTask, { text })
        : { ...await ctx.runMutation(chat.startTask, { text, folder: { kind: "chosen", path: parent.folder } }),
          folder: parent.folder };
      if (isFailure(child) || !child) throw new Error("The child's worktree could not be created.");
      const { threadId: childThreadId, messageId, folder } = child;
      task = await ctx.runMutation(internal["task-data"].attach, {
        taskId, childThreadId, messageId, folder,
        ...("branch" in child && { branch: child.branch }),
        ...("warning" in child && child.warning && { error: "Couldn't create the child's worktree." }),
        agent: childAgent, access: parent.access, model,
        ...(selected.model && { modelName: selected.model.name }),
        ...(selected.effort && { effort: selected.effort }),
        ...(selected.speed && { speed: selected.speed }),
        ...(selected.mode && { mode: selected.mode }),
      });
    } catch {
      task = await ctx.runMutation(internal["task-data"].failedToCreate, {
        taskId, error: "Couldn't create the child thread and its first turn.",
      });
    }
    return input.wait === false || !taskIsOpen(task) ? result(task) : waitForTask(ctx, taskId, TASK_WAIT_MS);
  },
});

export const status = action({
  on: "caller",
  description: "Read a task from your turn. Optionally wait up to four minutes for its result.",
  args: { taskId: v.id("tasks"), waitMs: v.optional(v.number()) },
  handler: (ctx, { taskId, waitMs = 0 }) => waitForTask(ctx, taskId, taskWait(waitMs)),
});

export const cancel = action({
  on: "caller",
  description: "Stop a child task started by your turn. Its thread and files are kept.",
  args: { taskId: v.id("tasks") },
  async handler(ctx, { taskId }) {
    const current = await ctx.runMutation(internal["task-data"].cancelOwned, { taskId });
    return "error" in current ? refused(current.error) : result(current.task);
  },
});
