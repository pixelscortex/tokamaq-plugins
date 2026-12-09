import { createHash, randomBytes } from "node:crypto";
import { action, createApi, isFailure, v, type FunctionReference } from "@tokamaq/sdk";
import { internal } from "./_generated/internal";
import { api } from "./_generated/api";
import { privateReports } from "./agent-turn";
import { code } from "./task-code";
import { api as chat } from "plugin:chat/server";
import { taskWorkspace } from "./schema";
import type { McpSession } from "../contracts";

const mcp = createApi<{
  lifecycle: {
    openTurn: FunctionReference<"action", { threadId: string; turnId: string; folder: string; ticket: string; agentId: string },
      { id?: string; session?: McpSession; notice?: string }>;
    closeTurn: FunctionReference<"action", { id: string }, null>;
  };
  hub: {
    hold: FunctionReference<"action", { id: string }, null>;
  };
}>("mcp");

export const open = action({
  on: "caller",
  args: { threadId: v.id("threads"), turnId: v.id("turns"), folder: v.string() },
  async handler(ctx, args) {
    const ticket = randomBytes(32).toString("hex");
    await ctx.runMutation(internal.mcpTicket.issue, { turnId: args.turnId, ticketHash: createHash("sha256").update(ticket).digest("hex") });
    try {
      return await ctx.runAction(mcp.lifecycle.openTurn, { ...args, ticket, agentId: "codex" });
    } finally {
      await ctx.runMutation(internal.mcpTicket.clear, { turnId: args.turnId });
    }
  },
});

export const close = action({
  on: "caller",
  args: { threadId: v.id("threads"), id: v.string() },
  handler: (ctx, { id }) => ctx.runAction(mcp.lifecycle.closeTurn, { id }),
});

export const hold = action({
  on: "caller",
  args: { threadId: v.id("threads"), id: v.string() },
  handler: (ctx, { id }) => ctx.runAction(mcp.hub.hold, { id }),
});

export const redact = action({
  on: "caller",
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

export const reserveTask = action({
  on: "caller",
  args: { threadId: v.id("threads"), parentTurnId: v.id("turns"), workspace: taskWorkspace },
  handler: (ctx, { parentTurnId, workspace }) =>
    ctx.runMutation(internal["task-data"].reserve, { parentTurnId, workspace, agent, model: "default" }),
});

export const attachTask = action({
  on: "caller",
  args: { threadId: v.id("threads"), taskId: v.id("tasks"), text: v.string(), workspace: taskWorkspace },
  async handler(ctx, { threadId, taskId, text, workspace }) {
    const folder = await ctx.runQuery(chat.deviceFolder, { threadId });
    if (!folder) throw new Error("Missing parent folder");
    const child = workspace === "worktree"
      ? await ctx.runAction(code.worktrees.startTask, { text })
      : { ...await ctx.runMutation(chat.startTask, { text, folder: { kind: "chosen", path: folder } }), folder };
    if (!child || isFailure(child)) throw new Error("Test child could not be created");
    const { messageId, threadId: childThreadId } = child;
    const task = await ctx.runMutation(internal["task-data"].attach, {
      taskId, childThreadId, messageId, folder: child.folder, agent, model: "default", access: "full",
      ...("branch" in child && { branch: child.branch }),
      ...("warning" in child && child.warning && { error: "Could not create the child's worktree." }),
    });
    return { task, messageId };
  },
});
