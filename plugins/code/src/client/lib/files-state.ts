import type { Id } from "@tokamaq/sdk";
import { state } from "@tokamaq/sdk/client";
import type { RepoTree } from "../../server/files";
import { openReview } from "./changes";

export type OpenFileTarget = {
  readonly threadId: Id<"threads">;
  readonly repoPath: string;
  readonly filePath: string;
};

/** The file currently selected in the Files panel. */
export const selectedFile = state<OpenFileTarget | undefined>(undefined);

/** Latest loaded file trees per thread so clicking a path in chat can resolve it immediately. */
const cachedTrees = new Map<Id<"threads">, readonly RepoTree[]>();

export function rememberTrees(threadId: Id<"threads">, repos: readonly RepoTree[]) {
  cachedTrees.set(threadId, repos);
}

export function openFileInPanel(target: OpenFileTarget) {
  openReview(target.threadId);
  selectedFile.set(target);
}

/**
 * Resolves a clicked file reference from chat (e.g. `packages/ui/src/menu.tsx`
 * or `src/client/api.tsx:42`) against the thread's attached repos and opens it.
 */
export function tryOpenPathFromChat(threadId: Id<"threads">, raw: string): boolean {
  const cleaned = raw
    .trim()
    .replace(/^['"`(]+|['"`),.;:]+$/g, "")
    .replace(/:\d+(?:-\d+)?$/, "")
    .replace(/#L\d+(?:-L\d+)?$/, "");
  if (!cleaned || cleaned.includes(" ") || !cleaned.includes(".")) return false;

  const repos = cachedTrees.get(threadId);
  if (!repos?.length) return false;

  for (const repo of repos) {
    const exact = repo.files.find((f) => f.path === cleaned);
    if (exact) {
      openFileInPanel({ threadId, repoPath: repo.path, filePath: exact.path });
      return true;
    }
  }
  for (const repo of repos) {
    const suffix = repo.files.find((f) => f.path.endsWith(`/${cleaned}`));
    if (suffix) {
      openFileInPanel({ threadId, repoPath: repo.path, filePath: suffix.path });
      return true;
    }
  }
  return false;
}
