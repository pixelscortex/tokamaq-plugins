import { runner, isFailure, v, type ArgsOf, type CallerActionContext, type Id } from "@tokamaq/sdk";
import { api as chat } from "plugin:chat/server";
import { offered } from "../shared/offered";
import { setupReason } from "../shared/turn-shared";
import { api } from "./_generated/api";
import { internal } from "./_generated/internal";
import { taskWorkspace } from "./schema";
import type { Task } from "./task-data";
import { delegator, promptRefusal, taskIsOpen, taskTitle, TASK_WAIT_MS, workspaceRefusal, taskWait } from "./task-limits";

import { code } from "./task-code";

type ChatThreadId = ArgsOf<typeof chat.resolveFolder>["threadId"];

/** Task results are local tool replies. A missing binding must not hide a
 * completed result or send an old workspace path back to a different device. */
async function localFolder(ctx: CallerActionContext, task: Task) {
  if (!task.childThreadId) return "";
  const folder = await ctx.runAction(chat.resolveFolder, { threadId: task.childThreadId as ChatThreadId }).catch(() => null);
  return typeof folder === "string" ? folder : "";
}

async function result(ctx: CallerActionContext, task: Task) {
  const { _id: taskId, childThreadId, state, summary, error, branch } = task;
  const folder = await localFolder(ctx, task);
  return { taskId, state, folder, ...(task.reports && { reports: task.reports }), ...(childThreadId && { childThreadId }), ...(summary && { summary }),
    ...(error && { error }), ...(branch && { branch }) };
}

function refused(error: string) {
  return { state: "refused" as const, error };
}

async function waitForTask(ctx: CallerActionContext, taskId: Id<"tasks">, waitMs: number, seenReports: number) {
  const deadline = Date.now() + waitMs;
  for (;;) {
    const current = await ctx.runQuery(internal["task-data"].readOwned, { taskId });
    if ("error" in current) return refused(current.error);
    if (!taskIsOpen(current.task) || (current.task.reports?.length ?? 0) > seenReports ||
        ctx.signal.aborted || Date.now() >= deadline) return result(ctx, current.task);
    await new Promise<void>((resolve) => setTimeout(resolve, Math.min(250, deadline - Date.now())));
  }
}

export const capabilities = runner.action({
  description: "List the agents, models and effort levels available to delegate to in this thread right now, plus any currently running delegated tasks.",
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
      runningTasks: await Promise.all(running.map(async (task) => ({
        taskId: task._id,
        agent: task.agent,
        ...(task.model ? { model: task.model } : {}),
        state: task.state,
        folder: await localFolder(ctx, task),
        ...(task.branch ? { branch: task.branch } : {}),
      }))),
    };
  },
});

export const delegate = runner.action({
  description: "Start a child agent on a task. Optional effort must match one of the selected model's efforts from ai/tasks:capabilities. Wait for needed results before ending your turn. Unfinished children stop when your turn ends.",
  args: {
    agent: v.string(), model: v.optional(v.string()), effort: v.optional(v.string()), prompt: v.string(),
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
    const selected = offered(info, {
      ...(preferred !== null && { model: preferred }),
      ...(input.effort !== undefined && { effort: input.effort }),
    });
    if (input.model !== undefined && selected.model?.id !== input.model)
      return refused("That model is not offered by this agent.");
    if (input.effort !== undefined && selected.effort !== input.effort) {
      const levels = selected.model?.efforts ?? [];
      return refused(levels.length
        ? `Unsupported effort for this model. Choose one of ${levels.join(", ")}.`
        : "This model does not support effort selection. Omit effort.");
    }
    let repo: object | null = null;
    if (input.workspace !== "shared") {
      try {
        const folder = await ctx.runAction(chat.resolveFolder, { threadId: parent.threadId as string as ChatThreadId });
        if (!folder || isFailure(folder)) return refused("The parent thread has no folder on this device.");
        const inspected = await ctx.runAction(code.worktrees.inspect, { folder });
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
      parentTurnId: parent.turnId, agent: childAgent, model, workspace, title: taskTitle(input.prompt),
    });
    if ("error" in reservation) return refused(reservation.error);
    const taskId = reservation.taskId;
    const text = input.prompt;
    const delegatedBy = delegator(parent);
    let task;
    try {
      const child = workspace === "worktree"
        ? await ctx.runAction(code.worktrees.startTask, { text, delegatedBy })
        : await ctx.runAction(chat.startLocalTask, { text, delegatedBy });
      if (isFailure(child) || !child) throw new Error("The child's worktree could not be created.");
      const { threadId: childThreadId, messageId } = child;
      task = await ctx.runMutation(internal["task-data"].attach, {
        taskId, childThreadId, messageId,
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
    return input.wait === false || !taskIsOpen(task) ? result(ctx, task) : waitForTask(ctx, taskId, TASK_WAIT_MS, 0);
  },
});

export const status = runner.action({
  description: "Read child reports and results. Pass the number of reports already seen as seenReports to wait for a new report or completion, up to four minutes.",
  args: { taskId: v.id("tasks"), waitMs: v.optional(v.number()), seenReports: v.optional(v.number()) },
  handler: (ctx, { taskId, waitMs = 0, seenReports = 0 }) => waitForTask(ctx, taskId, taskWait(waitMs), seenReports),
});

export const cancel = runner.action({
  description: "Stop a child task started by your turn. Its thread and files are kept.",
  args: { taskId: v.id("tasks") },
  async handler(ctx, { taskId }) {
    const current = await ctx.runMutation(internal["task-data"].cancelOwned, { taskId });
    return "error" in current ? refused(current.error) : result(ctx, current.task);
  },
});
