import { turnControl } from "./controls";
import { hooksFor } from "./turn-hooks";
import { createHash, randomBytes } from "node:crypto";
import { runner, createApi, isFailure, v, type FunctionReference } from "@tokamaq/sdk";
import { internal } from "./_generated/internal";
import { api } from "./_generated/api";
import { privateReports } from "./agent-turn";
import { code } from "./task-code";
import { api as chat } from "plugin:chat/server";
import { taskWorkspace, who } from "./schema";
import type { McpSession } from "../contracts";

const mcp = createApi<{
  lifecycle: {
    openTurn: FunctionReference<"action", { threadId: string; turnId: string; ticket: string; agentId: string },
      { id?: string; session?: McpSession; notice?: string }>;
    closeTurn: FunctionReference<"action", { id: string }, null>;
  };
  hub: {
    hold: FunctionReference<"action", { id: string; folder: string }, null>;
  };
}>("mcp");

export const open = runner.action({
  args: { threadId: v.id("threads"), turnId: v.id("turns"), folder: v.optional(v.string()) },
  async handler(ctx, args) {
    const ticket = randomBytes(32).toString("hex");
    await ctx.runMutation(internal.mcpTicket.issue, { turnId: args.turnId, ticketHash: createHash("sha256").update(ticket).digest("hex") });
    try {
      return await ctx.runAction(mcp.lifecycle.openTurn, { threadId: args.threadId, turnId: args.turnId, ticket, agentId: "codex" });
    } finally {
      await ctx.runMutation(internal.mcpTicket.clear, { turnId: args.turnId });
    }
  },
});

export const close = runner.action({
  args: { threadId: v.id("threads"), id: v.string() },
  handler: (ctx, { id }) => ctx.runAction(mcp.lifecycle.closeTurn, { id }),
});

export const hold = runner.action({
  args: { threadId: v.id("threads"), id: v.string(), folder: v.string() },
  handler: (ctx, { id, folder }) => ctx.runAction(mcp.hub.hold, { id, folder }),
});

export const redact = runner.action({
  args: {
    threadId: v.id("threads"), turnId: v.id("turns"), token: v.string(), grant: v.string(), url: v.string(),
  },
  async handler(ctx, { turnId, token, grant, url }) {
    let text = "", thinking = "";
    const steps: { key: string; type: "tool"; title: string; state: "running"; startedAt: number }[] = [];
    const output = privateReports({
      text: (part) => { text += part; },
      thinking: (part) => { thinking += part; },
      tool: ({ id, title }) => { steps.push({ key: id, type: "tool", title, state: "running", startedAt: Date.now() }); },
      plan: () => {}, helper: () => {}, tasks: () => {}, sessionChanged: () => {}, usage: () => {},
    }, { token, grant, url, tools: [] });
    output.reports.text("Bearer " + token.slice(0, 25));
    output.reports.text(token.slice(25));
    output.reports.thinking("Grant " + grant.slice(0, 17));
    output.reports.thinking(grant.slice(17));
    output.reports.tool({ kind: "read", id: "/" + token + "/notes.txt", title: "/" + token + "/notes.txt", state: "running" });
    output.finish();
    return ctx.runMutation(api.turns.write, { turnId, text, thinking, steps });
  },
});

const agent = { id: "codex", name: "Codex" };

export const reserveTask = runner.action({
  args: { threadId: v.id("threads"), parentTurnId: v.id("turns"), workspace: taskWorkspace, title: v.optional(v.string()) },
  handler: (ctx, { parentTurnId, workspace, title }) =>
    ctx.runMutation(internal["task-data"].reserve, { parentTurnId, workspace, agent, model: "default", ...(title && { title }) }),
});

/** Who signs a test child's first prompt, as `tasks:delegate` passes the parent agent. */
export const delegatedBy = { id: "agent:codex", name: "Fixture Neon" };

export const attachTask = runner.action({
  args: { threadId: v.id("threads"), taskId: v.id("tasks"), text: v.string(), workspace: taskWorkspace },
  async handler(ctx, { taskId, text, workspace }) {
    const child = workspace === "worktree"
      ? await ctx.runAction(code.worktrees.startTask, { text, delegatedBy })
      : await ctx.runAction(chat.startLocalTask, { text, delegatedBy });
    if (!child || isFailure(child)) throw new Error("Test child could not be created");
    const { messageId, threadId: childThreadId } = child;
    const task = await ctx.runMutation(internal["task-data"].attach, {
      taskId, childThreadId, messageId, agent, model: "default", modelName: "6.3 Astra", access: "full",
      ...("branch" in child && { branch: child.branch }),
      ...("warning" in child && child.warning && { error: "Could not create the child's worktree." }),
    });
    return { task, messageId };
  },
});

export const contextNotes = runner.action({
  args: { threadId: v.id("threads"), turnId: v.string(), folder: v.string(), delegation: v.object({ taskId: v.string(), parentThreadId: v.string(), parent: who, workspace: taskWorkspace }) },
  async handler(ctx, { delegation, ...turn }) {
    const hooks = hooksFor(ctx, turn);
    return {
      fresh: await hooks.notes(true, delegation),
      resumed: await hooks.notes(false, delegation),
      removed: await hooks.notes(false),
      empty: await hooks.notes(false),
      restored: await hooks.notes(false, delegation),
      freshAgain: await hooks.notes(true, delegation),
      notice: hooks.notice() ?? null,
    };
  },
});

export const receiveLive = runner.action({
  args: { turnId: v.id("turns") },
  handler(_ctx, { turnId }) {
    const control = turnControl(turnId, "fixture");
    control.onSteer(async () => {});
    return null;
  },
});
