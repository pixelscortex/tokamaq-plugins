import { createEffect, type Accessor } from "solid-js";
import { isFailure, type Id, type TokamaqClient } from "@tokamaq/sdk";
import { resolveFolder, showNotice, type Thread } from "plugin:chat/client";
import { api } from "../../server/_generated/api";
import { problemText } from "./problem";
import { setupNotice } from "./project-thread";

/**
 * Worktrees follow their thread: settling removes them when nothing would be lost, and
 * reopening brings them back. Watching the threads covers every way to settle one.
 */
export function followSettling(client: TokamaqClient, threads: Accessor<ReadonlyMap<string, Thread>>): void {
  let before: ReadonlyMap<string, boolean> = new Map();
  createEffect(
    () => new Map([...threads().values()].map((thread) => [thread._id, thread.archived ?? false] as const)),
    (now) => {
      for (const [id, archived] of now) {
        const last = before.get(id);
        if (last === undefined || last === archived) continue;
        if (!archived) void reopen(client, id);
        else {
          const tasks = [...threads().values()].filter((thread) => thread.parentThreadId === id && !thread.archived);
          void settle(client, [id, ...tasks.map((thread) => thread._id)]);
        }
      }
      before = now;
    },
  );
}

async function settle(client: TokamaqClient, threadIds: readonly Id<"threads">[]) {
  const kept = new Set<string>();
  for (const threadId of threadIds) {
    try {
      const reason = await client.action(api.worktrees.settled, { threadId });
      if (!isFailure(reason) && reason) kept.add(reason);
    } catch (cause) {
      kept.add(problemText(cause, "Its worktrees could not be removed."));
    }
  }
  if (kept.size) showNotice(`Settled. ${[...kept].join(" ")}`);
}

async function reopen(client: TokamaqClient, threadId: Id<"threads">) {
  try {
    const restored = await client.action(api.worktrees.reopened, { threadId });
    if (isFailure(restored) || !restored) return;
    await resolveFolder(client, threadId);
    if (!restored.setup) return;
    const results = await client.action(api.worktrees.setup, { threadId });
    const notice = isFailure(results) ? "The setup command could not run." : setupNotice(results);
    if (notice) showNotice(notice);
  } catch (cause) {
    showNotice(`Reopened, but its worktrees are not back. ${problemText(cause, "Use Restore in the thread’s header.")}`);
  }
}
