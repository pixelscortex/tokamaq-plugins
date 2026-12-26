export type SavedProject = {
  readonly _id: string;
  readonly name: string;
  readonly repos: readonly string[];
  readonly repoOptions?: readonly { readonly path: string; readonly baseRef?: string; readonly setup?: string; readonly remote?: string; readonly localFolder?: string }[];
  readonly workspace?: "worktrees" | "original";
  readonly cleanup?: string;
  readonly branchNames?: string;
  readonly lastRepos?: readonly string[];
};

export type ThreadLike = {
  readonly _id: string;
  readonly title: string;
  readonly parentThreadId?: string;
  readonly scope?: { readonly surface: string; readonly projectId?: string };
  readonly folderOrigin?: string;
  readonly folder?: { readonly kind: "chosen"; readonly path: string } | { readonly kind: "own"; readonly path?: string };
  readonly updatedAt: number;
};

export type GroupedThread<T extends ThreadLike = ThreadLike> = {
  readonly thread: T;
  readonly children: readonly T[];
};

export type ProjectGroup<T extends ThreadLike = ThreadLike> = {
  readonly id: string;
  readonly savedId?: string;
  readonly name: string;
  readonly repos: readonly string[];
  readonly threads: readonly GroupedThread<T>[];
};

export function normalizePath(p: string): string {
  return p.trim().replace(/[\\/]+$/, "");
}

export function basenameOf(p: string): string {
  const cleaned = normalizePath(p);
  const parts = cleaned.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] ?? cleaned;
}

/**
 * Groups code-related threads (those attached to a chosen folder or children of
 * one) into Projects, nesting spawned child threads under their parent thread.
 * Plain chat threads without a project are left out.
 */
export function groupCodeThreads<T extends ThreadLike>(
  savedProjects: readonly SavedProject[],
  threads: readonly T[],
): ProjectGroup<T>[] {
  const byId = new Map(threads.map((t) => [t._id, t]));
  const childrenByParent = new Map<string, T[]>();

  for (const t of threads) {
    if (t.parentThreadId && byId.has(t.parentThreadId)) {
      let list = childrenByParent.get(t.parentThreadId);
      if (!list) childrenByParent.set(t.parentThreadId, (list = []));
      list.push(t);
    }
  }
  for (const list of childrenByParent.values()) {
    list.sort((a, b) => b.updatedAt - a.updatedAt);
  }

  const groupMap = new Map<string, {
    id: string;
    savedId?: string;
    name: string;
    repos: string[];
    threads: GroupedThread<T>[];
  }>();

  const repoToGroupId = new Map<string, string>();
  for (const proj of savedProjects) {
    const id = `saved:${proj._id}`;
    const repos = proj.repos.map(normalizePath).filter(Boolean);
    groupMap.set(id, {
      id,
      savedId: proj._id,
      name: proj.name,
      repos,
      threads: [],
    });
    for (const r of repos) repoToGroupId.set(r, id);
  }
  // Threads from before a project switched to the remote ran in the person's folder.
  for (const proj of savedProjects) for (const { localFolder } of proj.repoOptions ?? []) {
    const folder = localFolder && normalizePath(localFolder);
    if (folder && !repoToGroupId.has(folder)) repoToGroupId.set(folder, `saved:${proj._id}`);
  }

  for (const t of threads) {
    // Child threads appear under their parent thread, not as top-level rows.
    if (t.parentThreadId && byId.has(t.parentThreadId)) continue;

    const folderPath = t.folder?.kind === "chosen" ? normalizePath(t.folderOrigin ?? t.folder.path) : "";
    if (t.scope ? t.scope.surface !== "code" : !folderPath) continue;

    // Explicit membership survives a missing Runner, a moved repo and two
    // projects sharing a checkout. Only unscoped rows need path inference.
    const saved = t.scope?.projectId && `saved:${t.scope.projectId}`;
    let groupId = saved ? (groupMap.has(saved) ? saved : undefined) : repoToGroupId.get(folderPath);
    if (!groupId && (saved || !folderPath)) {
      groupId = `detached:${saved ?? t._id}`;
      if (!groupMap.has(groupId)) groupMap.set(groupId, {
        id: groupId, name: "Unlinked project", repos: [], threads: [],
      });
    }
    if (!groupId) {
      // Check if folderPath is a subfolder of any saved project's repo.
      for (const [repo, id] of repoToGroupId) {
        if (folderPath.startsWith(`${repo}/`) || folderPath.startsWith(`${repo}\\`)) {
          groupId = id;
          break;
        }
      }
    }

    if (!groupId) {
      const name = basenameOf(folderPath);
      groupId = `auto:${folderPath}`;
      if (!groupMap.has(groupId)) {
        groupMap.set(groupId, {
          id: groupId,
          name,
          repos: [folderPath],
          threads: [],
        });
      }
    }

    const group = groupMap.get(groupId)!;
    group.threads.push({
      thread: t,
      children: childrenByParent.get(t._id) ?? [],
    });
  }

  return [...groupMap.values()]
    .map((g) => ({
      ...g,
      threads: g.threads.sort((a, b) => b.thread.updatedAt - a.thread.updatedAt),
    }))
    .sort((a, b) => {
      const aLatest = a.threads[0]?.thread.updatedAt ?? 0;
      const bLatest = b.threads[0]?.thread.updatedAt ?? 0;
      if (aLatest !== bLatest) return bLatest - aLatest;
      return a.name.localeCompare(b.name);
    });
}
