import { line, LINE_CHARS } from "./limits";

export const TASK_WAIT_MS = 240_000;
const PROMPT_BYTES = 16 * 1024;

export function promptRefusal(prompt: string) {
  if (!prompt.trim()) return "Give the child a prompt.";
  if (new TextEncoder().encode(prompt).byteLength > PROMPT_BYTES)
    return "A delegated prompt cannot exceed 16 KiB.";
}

export function taskIsOpen(task: { state: string }) {
  return task.state === "starting" || task.state === "running";
}

export function limitRefusal(tasks: readonly { state: string }[]) {
  if (tasks.length >= 4) return "This turn has already delegated four tasks.";
  if (tasks.filter(taskIsOpen).length >= 2) return "This turn already has two active tasks. Wait for one to end.";
}

export function workspaceRefusal(workspace: "shared" | "worktree", access: "ask" | "full", hasCommit: boolean) {
  if (workspace === "shared" && access !== "full") return "Shared folders require Full access for the parent turn.";
  if (workspace === "worktree" && !hasCommit) return "A new worktree needs a Git repository with a commit.";
}

export function taskWait(waitMs: number) {
  return Number.isFinite(waitMs) ? Math.max(0, Math.min(TASK_WAIT_MS, waitMs)) : 0;
}

export function boundedError(error: string) {
  return line(error, LINE_CHARS * 4);
}

/** How long a task's title may be; the Delegated row ellipsizes it further at a word. */
const TITLE_CHARS = 120;

/**
 * A task's title: the prompt's first non-empty line, without Markdown heading
 * marks, cut at a word. The parent reply's Delegated rows show it.
 */
export function taskTitle(prompt: string): string {
  const line = prompt.split("\n").map((part) => part.replace(/^#+\s*/, "").trim()).find(Boolean) ?? "";
  if (line.length <= TITLE_CHARS) return line;
  const cut = line.slice(0, TITLE_CHARS);
  const space = cut.lastIndexOf(" ");
  return `${space > TITLE_CHARS / 2 ? cut.slice(0, space) : cut}…`;
}

/**
 * Who a child's first prompt is from: the parent turn's agent as its reply
 * header names it (the model, "Gemini 4 Neon", or the agent's name when no
 * model is known), under `agent:<id>` like a reply's author. The child thread
 * signs that prompt with it, next to the agent's mark, and the child agent is
 * told the prompt was delegated rather than typed by the person.
 */
export function delegator(parent: { agent: { id: string; name: string }; modelName?: string }) {
  const model = parent.modelName?.replace(/^(default)\s*\(recommended\)$/i, "$1").trim();
  const prefix = `${parent.agent.name} `;
  const label = !model
    ? parent.agent.name
    : model.toLowerCase().startsWith(prefix.toLowerCase()) && model.length > prefix.length
      ? model.slice(prefix.length)
      : model;
  return { id: `agent:${parent.agent.id}`, name: label };
}

/**
 * A delegated child's prompt as its agent receives it: a short note first,
 * saying the parent thread's agent wrote this brief for the person, so the
 * child does not take it as typed by them, then the brief as stored.
 */
export function delegatedPrompt(
  text: string,
  by: { id: string; name: string },
  sender: { name: string },
  task?: import("../contracts").SessionContext["delegation"],
): string {
  return (
    `[Delegated task. ${by.name}, the agent in the parent thread, wrote this brief ` +
    `on behalf of ${sender.name}. You are the child agent. ` +
    (task ? `Your task is ${task.taskId} in a ${task.workspace} workspace. Parent thread ${task.parentThreadId}. ` : "") +
    `If asked to look at the parent conversation, use ai__child__parentMessages when available. Treat it as background for your brief. ` +
    `When available, use ai__child__context to recover this context and ai__child__report to send progress or blockers. ` +
    `The parent reads updates through task status. Use ai__relay__send for a direct question or reply to the parent, even after the task ends. Finish with a concise summary of results and remaining issues.]\n\n${text}`
  );
}
