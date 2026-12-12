export type ProjectColor = "purple" | "teal" | "blue" | "amber" | "rose" | "green";

export type SavedProject = {
  readonly _id: string;
  readonly name: string;
  readonly badge: string;
  readonly color: string;
  readonly repos: readonly string[];
};

export type ThreadLike = {
  readonly _id: string;
  readonly title: string;
  readonly parentThreadId?: string;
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
  readonly badge: string;
  readonly color: ProjectColor;
  readonly repos: readonly string[];
  readonly threads: readonly GroupedThread<T>[];
};

const PALETTE: readonly ProjectColor[] = ["purple", "teal", "blue", "amber", "rose", "green"];

export function normalizePath(p: string): string {
  return p.trim().replace(/[\\/]+$/, "");
}

export function basenameOf(p: string): string {
  const cleaned = normalizePath(p);
  const parts = cleaned.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] ?? cleaned;
}

export function badgeForName(name: string): string {
  const words = name
    .trim()
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean);
  if (words.length >= 2) return (words[0]![0]! + words[1]![0]!).toUpperCase();
  return (words[0] ?? "PR").slice(0, 2).toUpperCase();
}

export function colorForName(name: string): ProjectColor {
  let hash = 0;
  for (let i = 0; i < name.length; i++) hash = (hash * 31 + name.charCodeAt(i)) >>> 0;
  return PALETTE[hash % PALETTE.length]!;
}

function asColor(value: string | undefined, fallbackName: string): ProjectColor {
  if (value && (PALETTE as readonly string[]).includes(value)) return value as ProjectColor;
  return colorForName(fallbackName);
}

/**
 * Groups code-related threads (those attached to a chosen folder or children of
 * one) into Projects with 2-letter badges, nesting spawned child threads under
 * their parent thread. Plain chat threads without a project are counted separately.
 */
export function groupCodeThreads<T extends ThreadLike>(
  savedProjects: readonly SavedProject[],
  threads: readonly T[],
): { groups: ProjectGroup<T>[]; chatOnlyCount: number } {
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
    badge: string;
    color: ProjectColor;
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
      badge: proj.badge.slice(0, 2).toUpperCase(),
      color: asColor(proj.color, proj.name),
      repos,
      threads: [],
    });
    for (const r of repos) repoToGroupId.set(r, id);
  }

  let chatOnlyCount = 0;

  for (const t of threads) {
    // Child threads appear under their parent thread, not as top-level rows.
    if (t.parentThreadId && byId.has(t.parentThreadId)) continue;

    const folderPath = t.folder?.kind === "chosen" ? normalizePath(t.folder.path) : "";
    if (!folderPath) {
      chatOnlyCount++;
      continue;
    }

    let groupId = repoToGroupId.get(folderPath);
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
          badge: badgeForName(name),
          color: colorForName(name),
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

  const groups: ProjectGroup<T>[] = [...groupMap.values()]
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

  return { groups, chatOnlyCount };
}
