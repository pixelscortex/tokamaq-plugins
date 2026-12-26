import { createRunner, v, type AuthContext, type DatabaseReader, type Id, type ModelForPlacement, type MutationContext, type Infer } from "@tokamaq/sdk";
import { absoluteWorktreePath, joinWorktreePath, projectWorktreeTarget, worktreePathKey, worktreeSlug, worktreeTarget } from "../shared/worktree-path";
import schema, { worktreeState } from "./schema";

type Model = ModelForPlacement<typeof schema, "runner">;
const { query, internalMutation } = createRunner(schema);
const threadArgs = { threadId: v.id("threads") };
const attempts = 8;

function callerRows(db: DatabaseReader<Model>, auth: AuthContext, threadId: Id<"threads">) {
  return db.query("worktrees").withIndex("by_caller", (q) =>
    q.eq("userId", auth.user.id).eq("deviceId", auth.device.id).eq("threadId", threadId)).collect();
}

/** The worktree the thread's turns run in. */
async function callerRow(db: DatabaseReader<Model>, auth: AuthContext, threadId: Id<"threads">) {
  return (await callerRows(db, auth, threadId)).find((row) => !row.extra) ?? null;
}

function deviceRows(db: DatabaseReader<Model>, deviceId: string) {
  return db.query("worktrees").withIndex("by_device", (q) => q.eq("deviceId", deviceId));
}

export const get = query({
  args: threadArgs,
  handler: ({ db, auth }, { threadId }) => callerRow(db, auth, threadId),
});

/** Every worktree of the thread, the one its turns run in first. */
export const all = query({
  args: threadArgs,
  handler: async ({ db, auth }, { threadId }) =>
    (await callerRows(db, auth, threadId)).sort((a, b) => Number(!!a.extra) - Number(!!b.extra) || a.createdAt - b.createdAt),
});

type Target = ReturnType<typeof worktreeTarget>;
type Seed = {
  dataRoot: string; repoRoot: string; gitCommonDir: string; digest: string; slug: string;
  worktreeRoot?: string; workspace?: string; name?: string; branch?: string;
};
type Reserved = Target & { gitCommonDir: string; reservedPath: string; recovery?: { gitDir: string; path: string } | null };

const randomHex = (words: number) => Array.from({ length: words }, () =>
  Math.floor(Math.random() * 0x100000000).toString(16).padStart(8, "0")).join("");

function conflicts(rows: Reserved[], target: Target & { gitCommonDir: string }) {
  const path = worktreePathKey(target.path);
  const identity = worktreePathKey(target.gitDir);
  // The repositories of one project thread share a branch name, so only the same repository collides.
  const repository = worktreePathKey(target.gitCommonDir);
  return rows.some((row) => (row.branch === target.branch && worktreePathKey(row.gitCommonDir) === repository) ||
    worktreePathKey(row.gitDir) === identity ||
    worktreePathKey(row.path) === path || worktreePathKey(row.reservedPath) === path ||
    (row.recovery && (worktreePathKey(row.recovery.gitDir) === identity || worktreePathKey(row.recovery.path) === path)));
}

async function reserve(db: DatabaseReader<Model>, deviceId: string, seed: Seed) {
  const rows = await deviceRows(db, deviceId).collect();
  for (let i = 0; i < attempts; i++) {
    const key = randomHex(4);
    const target = worktreeTarget(seed.dataRoot, seed.repoRoot, seed.gitCommonDir, seed.digest, seed.slug, key, seed.worktreeRoot);
    if (!conflicts(rows, { ...target, gitCommonDir: seed.gitCommonDir })) return { ...target, reservedPath: target.path };
  }
  throw new Error("Couldn’t reserve a unique worktree. Try again.");
}

const beginArgs = {
    ...threadArgs, text: v.string(), dataRoot: v.string(), repoRoot: v.string(),
    gitCommonDir: v.string(), digest: v.string(), prefix: v.string(), baseRef: v.string(), baseCommit: v.string(),
    worktreeRoot: v.optional(v.string()),
};

export const begin = internalMutation({
  args: beginArgs,
  handler: (ctx, input) => beginWorktree(ctx, input),
});

const beginInput = v.object(beginArgs);

function checkSeed(seed: Omit<Infer<typeof beginInput>, "threadId" | "text">) {
  if (![seed.dataRoot, seed.repoRoot, seed.gitCommonDir, ...(seed.worktreeRoot === undefined ? [] : [seed.worktreeRoot])]
        .every(absoluteWorktreePath) ||
      !/^[a-f0-9]{8}$/.test(seed.digest) || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(seed.baseCommit) ||
      /[\0\r\n]/.test(seed.prefix) ||
      (seed.prefix !== "" && seed.prefix.split("/").some((part) => !part || part === "." || part === "..")) ||
      (/^[a-z]:|^[/\\]{2}/i.test(seed.dataRoot) && seed.prefix.includes("\\")))
    throw new Error("Invalid worktree location or base commit.");
}

async function beginWorktree(
  ctx: MutationContext<Model>,
  { threadId, text, ...seed }: Infer<typeof beginInput>,
) {
  if (await callerRow(ctx.db, ctx.auth, threadId)) throw new Error("Thread already has a worktree.");
  checkSeed(seed);
  const slug = worktreeSlug(text);
  const target = await reserve(ctx.db, ctx.auth.device.id, { ...seed, slug });
  const row = {
    ...seed, ...target, slug,
    threadId,
    userId: ctx.auth.user.id,
    deviceId: ctx.auth.device.id,
    state: "provisioning" as const,
    createdAt: Date.now(),
  };
  await ctx.db.insert("worktrees", row);
  return row;
}

/** Reserves every repository of a project thread together: one folder, one branch name. */
export const beginProject = internalMutation({
  args: {
    ...threadArgs, text: v.string(), dataRoot: v.string(), worktreeRoot: v.string(), cleanup: v.optional(v.string()),
    repos: v.array(v.object({
      name: v.string(), repoRoot: v.string(), gitCommonDir: v.string(), digest: v.string(), prefix: v.string(),
      baseRef: v.string(), baseCommit: v.string(), setup: v.optional(v.string()),
    })),
  },
  async handler({ db, auth }, { threadId, text, dataRoot, worktreeRoot, cleanup, repos }) {
    if (!repos.length) throw new Error("Choose at least one repository.");
    if ((await callerRows(db, auth, threadId)).length) throw new Error("Thread already has a worktree.");
    const slug = worktreeSlug(text);
    const rows = await deviceRows(db, auth.device.id).collect();
    for (let i = 0; i < attempts; i++) {
      const suffix = randomHex(2).slice(0, 12);
      const workspace = joinWorktreePath(worktreeRoot, `${slug}-${suffix.slice(0, 6)}`);
      const branch = `tokamaq/${slug}-${suffix}`;
      const made = repos.map(({ setup, ...repo }, index) => {
        if (!repo.name || repo.name === "." || repo.name === ".." || /[\\/\0\r\n]/.test(repo.name)) throw new Error("Invalid repository name.");
        checkSeed({ ...repo, dataRoot, worktreeRoot });
        const target = projectWorktreeTarget(workspace, repo.name, repo.gitCommonDir, branch, randomHex(4));
        return {
          ...repo, ...target, dataRoot, worktreeRoot, workspace, slug, threadId, reservedPath: target.path,
          userId: auth.user.id, deviceId: auth.device.id, state: "provisioning" as const, createdAt: Date.now() + index,
          ...(index > 0 && { extra: true }), ...(setup && { setup }), ...(index === 0 && cleanup && { cleanup }),
        };
      });
      if (made.some((row) => conflicts(rows, row))) continue;
      for (const row of made) await db.insert("worktrees", row);
      return made;
    }
    throw new Error("Couldn’t reserve a unique worktree. Try again.");
  },
});

async function activeRow(db: DatabaseReader<Model>, auth: AuthContext, threadId: Id<"threads">, previousPath: string) {
  const row = (await callerRows(db, auth, threadId)).find((item) => item.path === previousPath);
  if (!row || row.pendingCleanup) throw new Error("The worktree changed. Try again.");
  return row;
}

export const update = internalMutation({
  args: { ...threadArgs, previousPath: v.string(), state: worktreeState },
  handler: async ({ db, auth }, { threadId, previousPath, state }) => {
    const row = await activeRow(db, auth, threadId, previousPath);
    await db.patch(row._id, { state });
    return null;
  },
});

export const retry = internalMutation({
  args: { ...threadArgs, previousPath: v.string() },
  handler: async (ctx, { threadId, previousPath }) => {
    const row = await activeRow(ctx.db, ctx.auth, threadId, previousPath);
    if (row.state !== "provisioning") throw new Error("This worktree has already been created.");
    const key = randomHex(4);
    const target = row.workspace && row.name
      ? projectWorktreeTarget(row.workspace, row.name, row.gitCommonDir, `tokamaq/${row.slug}-${key.slice(0, 12)}`, key)
      : await reserve(ctx.db, row.deviceId, row);
    await ctx.db.patch(row._id, target);
    return { ...row, ...target };
  },
});

export const recordSetup = internalMutation({
  args: {
    ...threadArgs, previousPath: v.string(),
    state: v.union(v.literal("running"), v.literal("done"), v.literal("failed")), folders: v.optional(v.array(v.string())),
  },
  handler: async ({ db, auth }, { threadId, previousPath, state, folders }) => {
    const row = await activeRow(db, auth, threadId, previousPath);
    await db.patch(row._id, { setupState: state, ...(folders && { setupFolders: folders }) });
    return null;
  },
});

/** Git already renamed the branch in every repository. Without a name, only stop asking for one. */
export const recordBranch = internalMutation({
  args: { ...threadArgs, branch: v.optional(v.string()) },
  handler: async ({ db, auth }, { threadId, branch }) => {
    for (const row of await callerRows(db, auth, threadId))
      if (!row.pendingCleanup) await db.patch(row._id, { branchNamed: true, ...(branch && { branch }) });
    return null;
  },
});

export const reserveRecovery = internalMutation({
  args: { ...threadArgs, previousPath: v.string() },
  handler: async ({ db, auth }, { threadId, previousPath }) => {
    const row = await activeRow(db, auth, threadId, previousPath);
    if (row.state === "provisioning") throw new Error("This worktree has not been created.");
    if (row.recovery) return row.recovery;
    const key = randomHex(4);
    // Git names its registration after the folder, so the staging folder is the key.
    const { gitDir, path } = row.workspace
      ? { gitDir: joinWorktreePath(row.gitCommonDir, "worktrees", key), path: joinWorktreePath(row.workspace, key) }
      : await reserve(db, row.deviceId, row);
    const recovery = { gitDir, path };
    await db.patch(row._id, { recovery, state: "missing" });
    return recovery;
  },
});

export const finishRecovery = internalMutation({
  args: { ...threadArgs, previousPath: v.string() },
  handler: async ({ db, auth }, { threadId, previousPath }) => {
    const row = await activeRow(db, auth, threadId, previousPath);
    if (!row.recovery) throw new Error("The worktree has no recovery registration.");
    // The folder is new, so what its setup command made is gone.
    await db.patch(row._id, { gitDir: row.recovery.gitDir, recovery: null, state: "ready", ...(row.setup && { setupState: "pending" as const }) });
    return null;
  },
});

/** With a Git registration, the thread's other repositories count too. */
export const otherLocations = query({
  args: { ...threadArgs, gitDir: v.optional(v.string()) },
  handler: async ({ db, auth }, { threadId, gitDir: own }) =>
    (await deviceRows(db, auth.device.id).collect())
      .filter((row) => row.userId === auth.user.id && (row.threadId !== threadId || (own !== undefined && row.gitDir !== own)))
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
    await ctx.db.patch(row._id, { path: folder, recovery: null, state: "ready" });
    return null;
  },
});

export const queueCleanup = internalMutation({
  args: threadArgs,
  async handler({ db, auth }, { threadId }) {
    for (const row of await callerRows(db, auth, threadId))
      if (!row.pendingCleanup) await db.patch(row._id, { pendingCleanup: true });
    const roots = await db.query("threadRepos").withIndex("by_caller_thread", (q) =>
      q.eq("userId", auth.user.id).eq("deviceId", auth.device.id).eq("threadId", threadId)).collect();
    for (const root of roots) await db.delete(root._id);
  },
});

export const pending = query({
  handler: async ({ db, auth }) => {
    const rows = await db.query("worktrees").withIndex("by_device", (q) => q.eq("deviceId", auth.device.id).eq("pendingCleanup", true)).collect();
    return [...new Set(rows.filter((row) => row.userId === auth.user.id).map((row) => row.threadId))];
  },
});

export const forget = internalMutation({
  args: threadArgs,
  handler: async ({ db, auth }, { threadId }) => {
    for (const row of await callerRows(db, auth, threadId))
      if (row.pendingCleanup) await db.delete(row._id);
    return null;
  },
});
