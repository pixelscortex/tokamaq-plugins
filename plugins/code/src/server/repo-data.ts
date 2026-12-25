import { createRunner, v, type AuthContext, type DatabaseReader, type Id, type ModelForPlacement } from "@tokamaq/sdk";
import { absoluteWorktreePath, joinWorktreePath } from "../shared/worktree-path";
import schema from "./schema";

type Local = ModelForPlacement<typeof schema, "runner">;
const { internalQuery, internalMutation, mutation, query } = createRunner(schema);
const thread = { threadId: v.id("threads") };
const root = { ...thread, path: v.string() };

function repoDisplayName(folder: string): string {
  return folder.split(/[\\/]/).filter(Boolean).at(-1) || folder;
}

function roots(db: DatabaseReader<Local>, auth: AuthContext, threadId: Id<"threads">) {
  return db.query("threadRepos").withIndex("by_caller_thread", (q) =>
    q.eq("userId", auth.user.id).eq("deviceId", auth.device.id).eq("threadId", threadId)).collect();
}

function worktreesOf(db: DatabaseReader<Local>, auth: AuthContext, threadId: Id<"threads">) {
  return db.query("worktrees").withIndex("by_caller", (q) =>
    q.eq("userId", auth.user.id).eq("deviceId", auth.device.id).eq("threadId", threadId)).collect();
}

export const list = query({
  args: thread,
  handler: async ({ db, auth }, { threadId }) => [
    ...(await worktreesOf(db, auth, threadId))
      .filter((row) => row.extra && !row.pendingCleanup && row.state === "ready")
      .map((row) => ({ path: joinWorktreePath(row.path, row.prefix), name: row.name ?? repoDisplayName(row.path), addedAt: row.createdAt, worktree: true })),
    ...(await roots(db, auth, threadId))
      .filter((row) => !row.primary)
      .map(({ path, name, addedAt }) => ({ path, name, addedAt, worktree: false })),
  ].sort((a, b) => a.addedAt - b.addedAt),
});

/** A single local snapshot. No Git, server lookup or branch resolution on file reads. */
export const ownList = internalQuery({
  args: thread,
  async handler({ db, auth }, { threadId }) {
    const worktrees = await worktreesOf(db, auth, threadId);
    const worktree = worktrees.find((row) => !row.extra);
    const rows = await roots(db, auth, threadId);
    const primary = worktree
      ? (!worktree.pendingCleanup && worktree.state === "ready" && joinWorktreePath(worktree.path, worktree.prefix))
      : rows.find((row) => row.primary)?.path;
    if (!primary) return [];
    return [
      { path: primary, name: worktree?.name ?? repoDisplayName(primary), primary: true },
      ...worktrees.filter((row) => row.extra && !row.pendingCleanup && row.state === "ready")
        .sort((a, b) => a.createdAt - b.createdAt)
        .map((row) => ({ path: joinWorktreePath(row.path, row.prefix), name: row.name ?? repoDisplayName(row.path), primary: false })),
      ...rows.filter((row) => !row.primary && row.path !== primary)
        .sort((a, b) => a.addedAt - b.addedAt)
        .map(({ path, name }) => ({ path, name, primary: false })),
    ];
  },
});

export const bind = internalMutation({
  args: root,
  async handler({ db, auth }, { threadId, path }) {
    if (!absoluteWorktreePath(path)) throw new Error("Choose an absolute folder path.");
    const rows = await roots(db, auth, threadId);
    const bound = rows.find((row) => row.primary);
    if (bound && bound.path !== path) throw new Error("A different root is already bound to this thread.");
    if (bound) return;
    const existing = rows.find((row) => row.path === path);
    if (existing) await db.patch(existing._id, { primary: true });
    else await db.insert("threadRepos", {
      threadId, userId: auth.user.id, deviceId: auth.device.id, primary: true,
      path, name: repoDisplayName(path), addedAt: Date.now(),
    });
  },
});

export const attach = mutation({
  args: root,
  async handler({ db, auth }, { threadId, path }) {
    if (!absoluteWorktreePath(path)) throw new Error("Choose an absolute repository folder path.");
    const rows = await roots(db, auth, threadId);
    if (rows.some((row) => row.path === path)) return;
    if (!rows.some((row) => row.primary)) {
      const worktree = (await worktreesOf(db, auth, threadId)).find((row) => !row.extra);
      if (!worktree || worktree.pendingCleanup) throw new Error("This thread has no folder on this device.");
    }
    await db.insert("threadRepos", {
      threadId, userId: auth.user.id, deviceId: auth.device.id,
      path, name: repoDisplayName(path), addedAt: Date.now(),
    });
  },
});

export const detach = mutation({
  args: root,
  async handler({ db, auth }, { threadId, path }) {
    for (const row of await roots(db, auth, threadId)) {
      if (!row.primary && row.path === path) await db.delete(row._id);
    }
  },
});
