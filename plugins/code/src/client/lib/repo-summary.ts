import { isFailure, type Id, type TokamaqClient } from "@tokamaq/sdk";
import { state } from "@tokamaq/sdk/client";
import { api } from "../../server/_generated/api";
import type { RepoState } from "../../server/repos";
import { oneAtATime } from "./changes";
import { onRunner, runnerCache, runnerMissing, windowClient } from "./runner";

export type { RepoState } from "../../server/repos";

const summariesFor = runnerCache(() => ({
  repos: state<Readonly<Record<string, readonly RepoState[]>>>({}),
  /** What each thread looked like when it was last read. */
  read: new Map<string, string>(),
}));

/** The thread's repositories as last read from this computer's Git. */
export function reposOf(threadId: string): readonly RepoState[] | undefined {
  const client = windowClient();
  return client && !runnerMissing(client) ? summariesFor(client).repos()[threadId] : undefined;
}

/**
 * Reads a thread's repositories once per `version`, so a quiet sidebar asks Git nothing.
 * The version changes when the thread does: a message, or a turn that starts or ends.
 */
export async function readRepos(client: TokamaqClient, threadId: Id<"threads">, version: string): Promise<void> {
  const { repos, read } = summariesFor(client);
  if (read.get(threadId) === version) return;
  read.set(threadId, version);
  const found = await oneAtATime(() => onRunner(client, () => client.action(api.repos.summary, { threadId }))).catch(() => undefined);
  if (!found || isFailure(found)) {
    if (read.get(threadId) === version) read.delete(threadId);
    return;
  }
  repos.set((all) => ({ ...all, [threadId]: found }));
}

export type Outcome =
  | { readonly kind: "counts"; readonly added: number; readonly removed: number }
  | { readonly kind: "text"; readonly text: string }
  | { readonly kind: "branch"; readonly branch: string };

/**
 * What the thread has produced, for the end of its row. A branch shows only for a thread
 * that shares the original folder, so seeing one means the thread is not isolated.
 */
export function outcomeOf(repos: readonly RepoState[] | undefined): Outcome | undefined {
  if (!repos?.length) return undefined;
  const own = repos.filter((repo) => repo.kind !== "original");
  if (!own.length) {
    const branch = repos.find((repo) => repo.branch)?.branch;
    return branch ? { kind: "branch", branch } : undefined;
  }
  const changes = own.flatMap((repo) => repo.changes ?? []);
  const sum = (key: "added" | "removed" | "untracked") => changes.reduce((total, change) => total + change[key], 0);
  if (sum("added") || sum("removed")) return { kind: "counts", added: sum("added"), removed: sum("removed") };
  if (sum("untracked")) return { kind: "text", text: `${sum("untracked")} new ${sum("untracked") === 1 ? "file" : "files"}` };
  return changes.some((change) => change.merged) ? { kind: "text", text: "Merged" } : undefined;
}
