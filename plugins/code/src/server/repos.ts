import { runner, v, type CallerActionContext, type Id } from "@tokamaq/sdk";
import { api } from "./_generated/api";
import { internal } from "./_generated/internal";
import { currentBranch, repoSummary, type RepoSummary } from "../local/changes";
import { repository } from "../local/git";
import { joinWorktreePath } from "../shared/worktree-path";

export type AttachedRepo = {
  readonly name: string;
  readonly path: string;
  readonly primary: boolean;
  readonly branch: string | null;
  readonly isGit: boolean;
};

export function resolveThreadRoots(ctx: CallerActionContext, threadId: Id<"threads">) {
  return ctx.runQuery(internal["repo-data"].ownList, { threadId });
}

export async function primaryRoot(ctx: CallerActionContext, threadId: Id<"threads">) {
  return (await resolveThreadRoots(ctx, threadId)).find((root) => root.primary)?.path;
}

export async function resolveThreadRepos(
  ctx: CallerActionContext,
  threadId: Id<"threads">,
): Promise<AttachedRepo[]> {
  const raw = await resolveThreadRoots(ctx, threadId);
  return Promise.all(
    raw.map(async (item) => {
      const repo = await repository(ctx, item.path).catch(() => null);
      if (!repo) return { ...item, branch: null, isGit: false };
      const branch = await currentBranch(ctx, repo).catch(() => null);
      return { ...item, branch, isGit: true };
    }),
  );
}

export const allForThread = runner.action({
  args: { threadId: v.id("threads") },
  handler: (ctx, { threadId }) => resolveThreadRepos(ctx, threadId),
});

export type RepoState = {
  readonly name: string;
  readonly path: string;
  readonly branch: string | null;
  /** A copy for this thread, a folder others use too, or a worktree that is gone from this computer. */
  readonly kind: "worktree" | "original" | "removed";
  readonly changes: Omit<RepoSummary, "branch"> | null;
  readonly setup: "running" | "done" | "failed" | null;
};

/** Every repository of the thread with its branch and, in its own worktrees, what changed. */
export const summary = runner.action({
  description: "Check the branch and setup state of each worktree for this thread.",
  args: { threadId: v.id("threads") },
  async handler(ctx, { threadId }): Promise<RepoState[]> {
    const rows = (await ctx.runQuery(api["worktree-data"].all, { threadId })).filter((row) => !row.pendingCleanup);
    const owned = rows.map(async (row): Promise<RepoState> => {
      const base = { name: row.name ?? row.repoRoot.split(/[\\/]/).filter(Boolean).at(-1) ?? row.repoRoot, path: row.path, setup: row.setupState ?? null };
      const found = row.state === "ready" &&
        await repoSummary(ctx, { root: row.path, prefix: "" }, { ref: row.baseRef, commit: row.baseCommit }).catch(() => undefined);
      if (!found) return { ...base, branch: row.branch, kind: "removed", changes: null };
      const { branch, ...changes } = found;
      return { ...base, branch, kind: "worktree", changes };
    });
    const paths = new Set(rows.map((row) => joinWorktreePath(row.path, row.prefix)));
    const others = (await resolveThreadRepos(ctx, threadId)).filter((repo) => !paths.has(repo.path))
      .map(({ name, path, branch }): RepoState => ({ name, path, branch, kind: "original", changes: null, setup: null }));
    return [...await Promise.all(owned), ...others];
  },
});
