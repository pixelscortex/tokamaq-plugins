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
