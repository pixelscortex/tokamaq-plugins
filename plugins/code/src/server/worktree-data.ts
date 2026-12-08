import { createFunctions, provide, v, type AuthContext, type DatabaseReader, type Id, type ModelFromSchema, type MutationContext, type Infer } from "@tokamaq/sdk";
import { threadDeletedServer } from "plugin:chat/contracts";
import { api as chat } from "plugin:chat/server";
import { absoluteWorktreePath, joinWorktreePath, worktreePathKey, worktreeSlug, worktreeTarget } from "../shared/worktree-path";
import schema, { worktreeState } from "./schema";

type Model = ModelFromSchema<typeof schema>;
const { mutation, query, internalMutation } = createFunctions(schema);
const threadArgs = { threadId: v.id("threads") };
const attempts = 8;

function callerRow(db: DatabaseReader<Model>, auth: AuthContext, threadId: Id<"threads">) {
  return db.query("worktrees").withIndex("by_caller", (q) =>
    q.eq("userId", auth.user.id).eq("deviceId", auth.device.id).eq("threadId", threadId)).first();
}

function deviceRows(db: DatabaseReader<Model>, deviceId: string) {
  return db.query("worktrees").withIndex("by_device", (q) => q.eq("deviceId", deviceId));
}

export const get = query({
  args: threadArgs,
  handler: ({ db, auth }, { threadId }) => callerRow(db, auth, threadId),
});

type Target = ReturnType<typeof worktreeTarget>;
type Seed = { dataRoot: string; repoRoot: string; gitCommonDir: string; digest: string; slug: string };

function conflicts(rows: (Target & { reservedPath: string; recovery?: { gitDir: string; path: string } | null })[], target: Target) {
  const path = worktreePathKey(target.path);
  const identity = worktreePathKey(target.gitDir);
  return rows.some((row) => row.branch === target.branch || worktreePathKey(row.gitDir) === identity ||
    worktreePathKey(row.path) === path || worktreePathKey(row.reservedPath) === path ||
    (row.recovery && (worktreePathKey(row.recovery.gitDir) === identity || worktreePathKey(row.recovery.path) === path)));
}

async function reserve(db: DatabaseReader<Model>, deviceId: string, seed: Seed) {
  const rows = await deviceRows(db, deviceId).collect();
  for (let i = 0; i < attempts; i++) {
    const key = Array.from({ length: 4 }, () =>
      Math.floor(Math.random() * 0x100000000).toString(16).padStart(8, "0")).join("");
    const target = worktreeTarget(seed.dataRoot, seed.repoRoot, seed.gitCommonDir, seed.digest, seed.slug, key);
    if (!conflicts(rows, target)) return { ...target, reservedPath: target.path };
  }
  throw new Error("Couldn’t reserve a unique worktree. Try again.");
}

const beginArgs = {
    text: v.string(), folderOrigin: v.string(), dataRoot: v.string(), repoRoot: v.string(),
    gitCommonDir: v.string(), digest: v.string(), prefix: v.string(), baseRef: v.string(), baseCommit: v.string(),
};

export const begin = mutation({
  args: beginArgs,
  handler: (ctx, input) => beginWorktree(ctx, input),
});

export const beginTask = internalMutation({
  args: beginArgs,
  handler: (ctx, input) => beginWorktree(ctx, input, true),
});

const beginInput = v.object(beginArgs);

async function beginWorktree(ctx: MutationContext<Model>, { text, folderOrigin, ...seed }: Infer<typeof beginInput>, delegated = false) {
  if (![seed.dataRoot, seed.repoRoot, seed.gitCommonDir].every(absoluteWorktreePath) ||
      !/^[a-f0-9]{8}$/.test(seed.digest) || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(seed.baseCommit) ||
      /[\0\r\n]/.test(seed.prefix) ||
      (seed.prefix !== "" && seed.prefix.split("/").some((part) => !part || part === "." || part === "..")) ||
      (/^[a-z]:|^[/\\]{2}/i.test(seed.dataRoot) && seed.prefix.includes("\\")))
    throw new Error("Invalid worktree location or base commit.");
  const slug = worktreeSlug(text);
  const target = await reserve(ctx.db, ctx.auth.device.id, { ...seed, slug });
  const started = await ctx.runMutation(delegated ? chat.startTask : chat.startThread, {
    text, folderOrigin, folder: { kind: "chosen", path: joinWorktreePath(target.path, seed.prefix) },
  });
  const row = {
    ...seed, ...target, slug,
    threadId: started.threadId,
    userId: ctx.auth.user.id,
    deviceId: ctx.auth.device.id,
    state: "provisioning" as const,
    createdAt: Date.now(),
  };
  await ctx.db.insert("worktrees", row);
  return { ...started, row };
}

async function activeRow(db: DatabaseReader<Model>, auth: AuthContext, threadId: Id<"threads">, previousPath: string) {
  const row = await callerRow(db, auth, threadId);
  if (!row || row.pendingCleanup || row.path !== previousPath) throw new Error("The worktree changed. Try again.");
  return row;
}

export const update = mutation({
  args: { ...threadArgs, previousPath: v.string(), state: worktreeState },
  handler: async ({ db, auth }, { threadId, previousPath, state }) => {
    const row = await activeRow(db, auth, threadId, previousPath);
    await db.patch(row._id, { state });
    return null;
  },
});

export const retry = mutation({
  args: { ...threadArgs, previousPath: v.string() },
  handler: async (ctx, { threadId, previousPath }) => {
    const row = await activeRow(ctx.db, ctx.auth, threadId, previousPath);
    if (row.state !== "provisioning") throw new Error("This worktree has already been created.");
    const target = await reserve(ctx.db, row.deviceId, row);
    await ctx.runMutation(chat.relocateFolder, {
      threadId, previousPath: joinWorktreePath(row.path, row.prefix), path: joinWorktreePath(target.path, row.prefix),
    });
    await ctx.db.patch(row._id, target);
    return { ...row, ...target };
  },
});

export const reserveRecovery = mutation({
  args: { ...threadArgs, previousPath: v.string() },
  handler: async ({ db, auth }, { threadId, previousPath }) => {
    const row = await activeRow(db, auth, threadId, previousPath);
    if (row.state === "provisioning") throw new Error("This worktree has not been created.");
    if (row.recovery) return row.recovery;
    const { gitDir, path } = await reserve(db, row.deviceId, row);
    const recovery = { gitDir, path };
    await db.patch(row._id, { recovery, state: "missing" });
    return recovery;
  },
});

export const finishRecovery = mutation({
  args: { ...threadArgs, previousPath: v.string() },
  handler: async ({ db, auth }, { threadId, previousPath }) => {
    const row = await activeRow(db, auth, threadId, previousPath);
    if (!row.recovery) throw new Error("The worktree has no recovery registration.");
    await db.patch(row._id, { gitDir: row.recovery.gitDir, recovery: null, state: "ready" });
    return null;
  },
});

export const otherLocations = query({
  args: threadArgs,
  handler: async ({ db, auth }, { threadId }) =>
    (await deviceRows(db, auth.device.id).collect())
      .filter((row) => row.userId === auth.user.id && row.threadId !== threadId)
      .map(({ path, gitDir, reservedPath, recovery }) => ({ path, gitDir, reservedPath, recovery: recovery ?? null })),
});

function within(path: string, root: string) {
  const key = worktreePathKey(root);
  return path === key || path.startsWith(key.endsWith("/") ? key : key + "/");
}

export const relocate = internalMutation({
  args: { ...threadArgs, previousPath: v.string(), folder: v.string() },
  handler: async (ctx, { threadId, previousPath, folder }) => {
    const row = await activeRow(ctx.db, ctx.auth, threadId, previousPath);
    if (row.state === "provisioning" || !absoluteWorktreePath(folder))
      throw new Error("Expected the absolute path of this thread’s linked worktree.");
    const others = (await deviceRows(ctx.db, row.deviceId).collect()).filter((other) => other._id !== row._id);
    const path = worktreePathKey(folder);
    if (within(path, row.repoRoot)) throw new Error("A thread’s worktree cannot be inside the original Git repository.");
    if (conflicts(others, { ...row, path: folder }) || others.some((other) =>
      [other.path, other.reservedPath, other.recovery?.path].some((root) =>
        root && (within(path, root) || within(worktreePathKey(root), folder)))))
      throw new Error("A thread’s worktree cannot be inside or contain another thread’s worktree.");
    await ctx.runMutation(chat.relocateFolder, {
      threadId, previousPath: joinWorktreePath(row.path, row.prefix), path: joinWorktreePath(folder, row.prefix),
    });
    await ctx.db.patch(row._id, { path: folder, recovery: null, state: "ready" });
    return null;
  },
});

export const queueCleanup = provide(threadDeletedServer, {
  after: internalMutation({
    args: { threadId: v.string() },
    handler: async ({ db }, { threadId }) => {
      const row = await db.query("worktrees").withIndex("by_thread", (q) => q.eq("threadId", threadId as Id<"threads">)).first();
      if (row) await db.patch(row._id, { pendingCleanup: true });
      return null;
    },
  }),
});

export const pending = query({
  handler: async ({ db, auth }) => {
    const rows = await db.query("worktrees").withIndex("by_device", (q) => q.eq("deviceId", auth.device.id).eq("pendingCleanup", true)).collect();
    return rows.filter((row) => row.userId === auth.user.id).map((row) => row.threadId);
  },
});

export const forget = mutation({
  args: threadArgs,
  handler: async ({ db, auth }, { threadId }) => {
    const row = await callerRow(db, auth, threadId);
    if (row?.pendingCleanup) await db.delete(row._id);
    return null;
  },
});
