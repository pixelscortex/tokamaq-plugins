/// <reference types="node" />
import { realpath, rmdir } from "node:fs/promises";
import { runner, fail, pluginOnly, type CallerActionContext, type Id, v } from "@tokamaq/sdk";
import { primaryRoot } from "./repos";
import { api as chat } from "plugin:chat/server";
import { currentBranch } from "../local/changes";
import { deleteSnapshots, folderPath, repository } from "../local/git";
import { isFullLocalPath, join, samePath } from "../local/paths";
import {
  addWorktree, baseCommit, branchProblem, branchPushed, branchTaken, canRemoveWorktree, defaultBranch, ignoredFolders, isSettled,
  baseBranches, holdsFiles, isManaged, originUrl, startingBranch, renameBranches, checkRepository, checkWorktreeLocation, ensureThreadFolder, existingPath, inspectFolder,
  locateWorktree, matchesWorktree, MISSING_WORKTREE, removeWorktree, repairWorktree, repositoryDigest, restoreWorktree,
} from "../local/worktrees";
import { ensureClone, restoreClone } from "../local/clones";
import { runCommand } from "../local/commands";
import { serial } from "../local/serial";
import { parseRemote } from "../shared/remote";
import { repositoryNames } from "../shared/worktree-path";
import { cleansWhenSettled, worktreeFolder } from "./settings";
import { api } from "./_generated/api";
import { internal } from "./_generated/internal";

const threadArgs = { threadId: v.id("threads") };
type Row = NonNullable<Awaited<ReturnType<typeof getWorktree>>>;

function getWorktree(ctx: CallerActionContext, threadId: Id<"threads">) {
  return ctx.runQuery(api["worktree-data"].get, { threadId });
}

function allWorktrees(ctx: CallerActionContext, threadId: Id<"threads">) {
  return ctx.runQuery(api["worktree-data"].all, { threadId });
}

function otherLocations(ctx: CallerActionContext, { threadId, gitDir }: Pick<Row, "threadId" | "gitDir">) {
  return ctx.runQuery(api["worktree-data"].otherLocations, { threadId, gitDir });
}

async function checkLocation(ctx: CallerActionContext, row: Pick<Row, "path" | "repoRoot" | "threadId" | "gitDir">) {
  await checkWorktreeLocation(row.path, row.repoRoot, await otherLocations(ctx, row));
}

type State = "provisioning" | "ready" | "missing";

export const inspect = runner.action({
  args: { folder: v.string() },
  async handler(ctx, { folder }) {
    try {
      const found = await inspectFolder(ctx, folder);
      if (!found) return found;
      const [defaultRef, managed, url] = await Promise.all([
        startingBranch(ctx, found.repoRoot), isManaged(ctx, found.repoRoot), originUrl(ctx, found.repoRoot),
      ]);
      // Only an address without a password leaves this function.
      const remote = managed || !url || !parseRemote(url) ? undefined : url;
      return { ...found, defaultRef: defaultRef ?? found.baseRef, ...(remote && { remote }) };
    } catch (cause) {
      return fail("GitInspectionFailed", { reason: errorText(cause) });
    }
  },
});

/** Gets Tokamaq's own copy of a remote repository, for a project to use. */
export const cloneRemote = runner.action({
  args: { remote: v.string() },
  async handler(ctx, { remote }) {
    if (ctx.call.threadId) throw new Error("Only a person can add a repository.");
    const parsed = parseRemote(remote);
    if (!parsed) throw new Error("Enter owner/repo or a Git address.");
    const { dataRoot, worktreeRoot } = await locations(ctx);
    const path = await ensureClone(ctx, join(worktreeRoot ?? dataRoot, "repos"), parsed);
    // The address that answered is the one to use again.
    return { path, remote: await originUrl(ctx, path) ?? remote };
  },
});

/** Where new worktrees and copies of remote repositories go. */
export const place = runner.action({
  async handler(ctx) {
    const { dataRoot, worktreeRoot } = await locations(ctx);
    return { folder: worktreeRoot ?? dataRoot, chosen: worktreeRoot !== undefined };
  },
});

export const branches = runner.action({
  args: { folder: v.string() },
  async handler(ctx, { folder }) {
    const found = await inspectFolder(ctx, folder);
    return found ? baseBranches(ctx, found.repoRoot) : [];
  },
});

export const start = runner.action({
  args: { folder: v.string(), text: v.string(), baseRef: v.optional(v.string()) },
  handler: (ctx, input) => startWorktree(ctx, input),
});

export const startTask = pluginOnly(runner.action({
  args: { text: v.string(), delegatedBy: v.optional(v.object({ id: v.string(), name: v.string() })) },
  async handler(ctx, { text, delegatedBy }) {
    const threadId = ctx.call.threadId;
    const folder = threadId && await primaryRoot(ctx, threadId);
    if (!folder) throw new Error("The parent thread has no folder on this device.");
    const parents = (await allWorktrees(ctx, threadId)).filter((row) => row.workspace && !row.pendingCleanup);
    if (parents.length) return startTaskWorktrees(ctx, parents, text, delegatedBy);
    return startWorktree(ctx, { folder, text }, true, delegatedBy);
  },
}));

/** The app's private folder, and the folder new worktrees go in. */
async function locations(ctx: CallerActionContext) {
  const data = process.env.TOKAMAQ_APP_DATA_DIR;
  if (!data || !isFullLocalPath(data)) throw new Error("This device did not provide an app data folder.");
  const dataRoot = folderPath(data);
  const chosen = await worktreeFolder(ctx);
  return { dataRoot, ...(chosen && { worktreeRoot: chosen }) };
}

type ProjectSeed = {
  name: string; repoRoot: string; gitCommonDir: string; digest: string; prefix: string; baseRef: string; baseCommit: string; setup?: string;
};

/** Reserves and makes the worktrees of a thread that already exists. A problem leaves them ready to retry. */
async function makeProjectWorktrees(ctx: CallerActionContext, threadId: Id<"threads">, text: string, repos: ProjectSeed[], cleanup?: string) {
  const { dataRoot, worktreeRoot } = await locations(ctx);
  const rows = await ctx.runMutation(internal["worktree-data"].beginProject, {
    threadId, text, dataRoot, worktreeRoot: worktreeRoot ?? join(dataRoot, "worktrees"), repos, ...(cleanup && { cleanup }),
  });
  let warning: string | undefined;
  try {
    await serial(threadId, async () => { for (const row of rows) await provision(ctx, row); });
  } catch (cause) {
    warning = `Couldn't create the worktree: ${errorText(cause)}`;
  }
  return { primary: rows[0]!, warning };
}

/**
 * A thread in a project: every chosen repository gets its own worktree on one branch name,
 * side by side in one folder. A folder without Git is attached where it is.
 */
export const startProject = runner.action({
  args: {
    text: v.string(), projectId: v.optional(v.id("projects")),
    repos: v.array(v.object({ path: v.string(), baseRef: v.optional(v.string()) })),
  },
  async handler(ctx, { text, projectId, repos }) {
    if (ctx.call.threadId) throw new Error("Only a person can start a project thread.");
    const project = projectId && (await ctx.runQuery(api.projects.list, {})).find((row) => row._id === projectId);
    if (projectId && !project) throw new Error("This project no longer exists.");
    const optionsOf = (path: string) => project?.repoOptions?.find((item) => samePath(item.path, path));
    const found = await Promise.all(repos.map(async (repo) => {
      const remote = parseRemote(optionsOf(repo.path)?.remote ?? "");
      if (remote && !await existingPath(repo.path)) {
        // Fails while the drive that holds the copies is away, instead of making another one.
        await locations(ctx);
        await restoreClone(ctx, repo.path, remote);
      }
      return { ...repo, git: await inspectFolder(ctx, repo.path) };
    }));
    const seeds: (Omit<ProjectSeed, "name"> & { folder: string })[] = [];
    const attached: string[] = [];
    /** A second folder of a repository that already has a worktree in this thread. */
    const inside: { index: number; prefix: string }[] = [];
    for (const { path, baseRef, git } of found) {
      if (!git) {
        attached.push(folderPath(path));
        continue;
      }
      const same = seeds.findIndex((seed) => samePath(seed.gitCommonDir, git.gitCommonDir));
      if (same >= 0) {
        if (seeds[same]!.prefix !== git.prefix) inside.push({ index: same, prefix: git.prefix });
        continue;
      }
      const options = optionsOf(path);
      const ref = baseRef?.trim() || options?.baseRef || await startingBranch(ctx, git.repoRoot) || git.baseRef;
      seeds.push({
        folder: folderPath(path), repoRoot: git.repoRoot, gitCommonDir: git.gitCommonDir, digest: repositoryDigest(git.repoRoot),
        prefix: git.prefix, baseRef: ref, baseCommit: ref === "HEAD" ? git.head : await baseCommit(ctx, git.repoRoot, ref),
        ...(options?.setup && { setup: options.setup }),
      });
    }
    const [first] = seeds;
    if (!first) return null;
    const names = repositoryNames(seeds.map((seed) => seed.repoRoot));
    const { threadId, messageId } = await ctx.runMutation(chat.startThread, {
      text, localFolder: "worktree", scope: { surface: "code", ...(projectId && { projectId }) },
    });
    const { primary, warning } = await makeProjectWorktrees(
      ctx, threadId, text, seeds.map(({ folder: _folder, ...seed }, index) => ({ ...seed, name: names[index]! })), project?.cleanup);
    const rows = await allWorktrees(ctx, threadId);
    for (const path of [...attached, ...inside.map(({ index, prefix }) => join(rows[index]!.path, prefix))])
      await ctx.runMutation(api["repo-data"].attach, { threadId, path });
    return {
      threadId, messageId, folder: join(primary.path, primary.prefix), folderOrigin: first.folder, branch: primary.branch,
      hasSetup: seeds.some((seed) => seed.setup), ...(warning && { warning }),
    };
  },
});

/** A delegated task gets its own copy of every repository the parent has, from the parent's current commits. */
async function startTaskWorktrees(ctx: CallerActionContext, parents: Row[], text: string, delegatedBy?: { id: string; name: string }) {
  const repos = await Promise.all(parents.map(async (row) => {
    const git = await inspectFolder(ctx, row.path);
    if (!git) throw new Error(`The parent thread’s ${row.name} worktree is missing.`);
    return {
      name: row.name!, repoRoot: row.repoRoot, gitCommonDir: row.gitCommonDir, digest: row.digest, prefix: row.prefix,
      baseRef: git.baseRef, baseCommit: git.head, ...(row.setup && { setup: row.setup }),
    };
  }));
  const { threadId, messageId } = await ctx.runMutation(chat.startTask, {
    text, localFolder: "worktree", ...(delegatedBy && { delegatedBy }),
  });
  const { primary, warning } = await makeProjectWorktrees(ctx, threadId, text, repos, parents[0]!.cleanup);
  return {
    threadId, messageId, folder: join(primary.path, primary.prefix), folderOrigin: join(parents[0]!.path, parents[0]!.prefix),
    branch: primary.branch, ...(warning ? { warning } : {}),
  };
}

/** Runs the project's setup commands that have not finished here. Failing leaves the worktree usable. */
export const setup = runner.action({
  args: threadArgs,
  handler: (ctx, { threadId }) => serial(threadId, async () => {
    const rows = (await allWorktrees(ctx, threadId)).filter((row) =>
      row.setup && row.state === "ready" && !row.pendingCleanup && row.setupState !== "done");
    return Promise.all(rows.map(async (row) => {
      const args = { threadId, previousPath: row.path };
      await ctx.runMutation(internal["worktree-data"].recordSetup, { ...args, state: "running" });
      const before = new Set(await ignoredFolders(ctx, row.path));
      const result = await runCommand(ctx, row.setup!, join(row.path, row.prefix), workspaceEnv(row))
        .catch((cause: unknown) => ({ ok: false, output: errorText(cause) }));
      // A second try keeps what the first one made.
      const made = (await ignoredFolders(ctx, row.path)).filter((folder) => !before.has(folder));
      const folders = [...new Set([...(row.setupFolders ?? []), ...made])];
      await ctx.runMutation(internal["worktree-data"].recordSetup, { ...args, state: result.ok ? "done" : "failed", folders });
      return { name: row.name ?? "", ...result };
    }));
  }),
});

const workspaceEnv = (row: Row) => ({ TOKAMAQ_WORKSPACE: row.workspace ?? row.path, TOKAMAQ_ORIGINAL: row.repoRoot });

export const nameBranch = runner.action({
  description: "Name the Git branch of the thread this turn runs in, in every one of its repositories. " +
    "Call it once, before the first push. A pushed branch keeps its name.",
  args: { branch: v.string() },
  async handler(ctx, { branch }) {
    const threadId = ctx.call.threadId as Id<"threads"> | undefined;
    if (!threadId) throw new Error("Only an agent's turn can name its thread's branch.");
    return serial(threadId, async () => {
      const name = branch.trim();
      const rows = (await allWorktrees(ctx, threadId)).filter((row) => !row.pendingCleanup);
      if (!rows.length) return { named: false, reason: "This thread works in the original folder, so its branch is not renamed." };
      if (rows.every((row) => row.branch === name)) return { named: true, branch: name };
      for (const row of rows) {
        if (row.state !== "ready" || await currentBranch(ctx, { root: row.path, prefix: "" }) !== row.branch)
          return { named: false, reason: `${row.name ?? row.path} is not on ${row.branch}, so no branch was renamed.` };
        if (await branchPushed(ctx, row)) {
          await ctx.runMutation(internal["worktree-data"].recordBranch, { threadId });
          return { named: false, reason: `${row.branch} was already pushed, so it keeps its name.` };
        }
        const problem = await branchProblem(ctx, row, name);
        if (problem) return { named: false, reason: rows.length > 1 && row.name ? `${row.name}: ${problem}` : problem };
      }
      await renameBranches(ctx, rows, name);
      await ctx.runMutation(internal["worktree-data"].recordBranch, { threadId, branch: name });
      return { named: true, branch: name };
    });
  },
});

async function startWorktree(
  ctx: CallerActionContext, { folder, text, baseRef }: { folder: string; text: string; baseRef?: string },
  delegated = false,
  delegatedBy?: { id: string; name: string },
) {
  const repo = await inspectFolder(ctx, folder);
  if (!repo) return null;
  const { dataRoot, worktreeRoot } = await locations(ctx);
  const ref = baseRef?.trim() || repo.baseRef;
  const commit = delegated || (!baseRef?.trim() && ref === "HEAD") ? repo.head : await baseCommit(ctx, repo.repoRoot, ref);
  const folderOrigin = folderPath(folder);
  const seed = {
    text, dataRoot, ...(worktreeRoot && { worktreeRoot }), repoRoot: repo.repoRoot, gitCommonDir: repo.gitCommonDir,
    digest: repositoryDigest(repo.repoRoot), prefix: repo.prefix, baseRef: ref, baseCommit: commit,
  };
  // Only ids and the worktree intent travel to the workspace. The reservation,
  // filesystem location and Git identity all stay on the originating Runner.
  const { threadId, messageId } = delegated
    ? await ctx.runMutation(chat.startTask, { text, localFolder: "worktree", ...(delegatedBy && { delegatedBy }) })
    : await ctx.runMutation(chat.startThread, { text, localFolder: "worktree" });
  const row = await ctx.runMutation(internal["worktree-data"].begin, { ...seed, threadId });
  let reserved: Row | typeof row = row;
  let warning: string | undefined;
  try {
    await serial(threadId, () => provision(ctx, row, (next) => { reserved = next; }));
  } catch (cause) {
    warning = `Couldn't create the worktree: ${errorText(cause)}`;
  }
  return {
    threadId, messageId, folder: join(reserved.path, reserved.prefix), folderOrigin, branch: reserved.branch,
    ...(warning ? { warning } : {}),
  };
}

function errorText(cause: unknown) {
  return cause instanceof Error ? cause.message : String(cause);
}

function mark(ctx: CallerActionContext, row: Pick<Row, "threadId" | "path">, state: State) {
  return ctx.runMutation(internal["worktree-data"].update, { threadId: row.threadId, previousPath: row.path, state });
}

/** False in a copy of the app's data: the worktree still belongs to the app that made it. */
const madeHere = (row: Pick<Row, "dataRoot">) => samePath(row.dataRoot, process.env.TOKAMAQ_APP_DATA_DIR ?? "");

function checkReservation(row: Pick<Row, "dataRoot" | "digest" | "repoRoot">) {
  if (!madeHere(row) || row.digest !== repositoryDigest(row.repoRoot))
    throw new Error("The worktree reservation does not match this Runner.");
}

async function provision(
  ctx: CallerActionContext, initial: Omit<Row, "_id" | "_creationTime">, reserved?: (row: Row) => void,
) {
  let row = initial;
  for (let attempt = 0; attempt < 8; attempt++) {
    checkReservation(row);
    if (!samePath(row.path, row.reservedPath)) throw new Error("The provisioning path is not reserved for this thread.");
    await checkRepository(ctx, row);
    if (await existingPath(row.path) || !await branchTaken(ctx, row)) {
      try {
        await addWorktree(ctx, row);
      } catch (cause) {
        if (await existingPath(row.path) || !await branchTaken(ctx, row)) throw cause;
      }
      if (await matchesWorktree(ctx, row.path, row)) {
        await ensureThreadFolder(row);
        await mark(ctx, row, "ready");
        return;
      }
    }
    if (attempt === 7) break;
    const next = await ctx.runMutation(internal["worktree-data"].retry, { threadId: row.threadId, previousPath: row.path });
    row = next;
    reserved?.(next);
  }
  throw new Error("Couldn’t create a branch with a unique name. Try again.");
}

async function callerWorktree(ctx: CallerActionContext, threadId: Id<"threads">) {
  const row = await getWorktree(ctx, threadId);
  return row?.pendingCleanup ? null : row;
}

async function requireWorktree(ctx: CallerActionContext, threadId: Id<"threads">) {
  const row = await callerWorktree(ctx, threadId);
  if (!row) throw new Error("This thread has no worktree on this device.");
  return row;
}

async function checkedState(ctx: CallerActionContext, row: Row): Promise<State> {
  if (row.state === "provisioning") return row.state;
  const state = await checkLocation(ctx, row).then(() => matchesWorktree(ctx, row.path, row)).catch(() => false) ? "ready" : "missing";
  if (state !== row.state) await mark(ctx, row, state);
  return state;
}

export const status = runner.action({
  args: threadArgs,
  handler: (ctx, { threadId }) => serial(threadId, async () => {
    const rows = (await allWorktrees(ctx, threadId)).filter((row) => !row.pendingCleanup);
    const row = rows.find((item) => !item.extra);
    if (!row) return null;
    const states: State[] = [];
    for (const item of rows) states.push(await checkedState(ctx, item));
    const state: State = states.includes("provisioning") ? "provisioning" : states.includes("missing") ? "missing" : "ready";
    const branch = state === "ready" ? await currentBranch(ctx, { root: row.path, prefix: "" }) : row.branch;
    return { state, branch, path: row.path };
  }),
});

/** Removes the worktrees of a settled thread. Says why they were kept, or that there was nothing to remove. */
async function removeSettled(ctx: CallerActionContext, threadId: Id<"threads">): Promise<{ removed: boolean; kept?: string }> {
  const row = await callerWorktree(ctx, threadId);
  const rows = (await allWorktrees(ctx, threadId)).filter((item) => !item.pendingCleanup);
  const thread = await ctx.runQuery(chat.getThread, { threadId });
  // A delegated task is settled with the thread that started it.
  const archived = thread?.archived ||
    (thread?.parentThreadId && (await ctx.runQuery(chat.getThread, { threadId: thread.parentThreadId }))?.archived);
  if (!row || !thread || !archived || thread.localFolder !== "worktree" || thread.createdBy !== ctx.auth.user.id ||
      thread.folderDevice !== ctx.auth.device.id || rows.every((item) => item.state !== "ready")) return { removed: false };
  const messages = await ctx.runQuery(chat.listMessages, { threadId });
  if (messages.some((message) => message.status === "streaming" || message.status === "queued"))
    return { removed: false, kept: "Wait until the thread has finished working." };
  const ready = rows.filter((item) => item.state === "ready");
  const { kept, reason } = await removeAll(ctx, row, ready, "settle", (item) => mark(ctx, item, "missing"));
  if (!kept.length) return { removed: true };
  if (reason) return { removed: false, kept: reason };
  const holding: string[] = [];
  for (const item of kept) if (await holdsFiles(ctx, item).catch(() => false)) holding.push(item.name ?? "it");
  return {
    removed: false,
    kept: holding.length
      ? `Worktree kept: ${holding.join(", ")} ${holding.length === 1 ? "has" : "have"} files that are not committed.`
      : "Worktree kept. Check for a moved folder, a different branch or an unfinished Git operation.",
  };
}

export const cleanSettled = runner.action({
  args: threadArgs,
  handler: (ctx, { threadId }) => serial(threadId, async () => {
    const { removed, kept } = await removeSettled(ctx, threadId);
    if (!removed) throw new Error(kept ?? "Only the creator can clean up a settled worktree on its original device.");
    return null;
  }),
});

/** What settling a thread does to its worktrees, unless the person turned it off. Returns why any were kept. */
export const settled = runner.action({
  args: threadArgs,
  async handler(ctx, { threadId }) {
    if (!await cleansWhenSettled(ctx)) return null;
    return serial(threadId, async () => (await removeSettled(ctx, threadId)).kept ?? null);
  },
});

/** Brings back the worktrees that settling removed. Returns whether a setup command has to run in them. */
export const reopened = runner.action({
  args: threadArgs,
  async handler(ctx, { threadId }) {
    return serial(threadId, async () => {
      const rows = (await allWorktrees(ctx, threadId)).filter((row) => !row.pendingCleanup);
      const missing = rows.filter((row) => row.state === "missing");
      if (!missing.length || (await ctx.runQuery(chat.getThread, { threadId }))?.archived) return null;
      for (const row of rows) await restoreOne(ctx, row);
      return { setup: missing.some((row) => row.setup) };
    });
  },
});

export const restore = runner.action({
  args: threadArgs,
  handler: (ctx, { threadId }) => serial(threadId, async () => {
    await requireWorktree(ctx, threadId);
    for (const row of await allWorktrees(ctx, threadId)) await restoreOne(ctx, row);
    return null;
  }),
});

async function restoreOne(ctx: CallerActionContext, row: Row) {
    const { threadId } = row;
    if (row.state === "provisioning") await provision(ctx, row);
    else {
      await checkLocation(ctx, row);
      if (!await matchesWorktree(ctx, row.path, row).catch(() => false)) {
        checkReservation(row);
        const args = { threadId, previousPath: row.path };
        const recovery = await ctx.runMutation(internal["worktree-data"].reserveRecovery, args);
        await restoreWorktree(ctx, row, recovery);
        await ensureThreadFolder(row);
        await ctx.runMutation(internal["worktree-data"].finishRecovery, args);
      } else {
        await ensureThreadFolder(row);
        if (row.state !== "ready") await mark(ctx, row, "ready");
      }
    }
}

/**
 * Removes a thread's worktrees together, or keeps them all when one holds work:
 * they refer to each other by relative paths. The project's cleanup command runs first.
 */
async function removeAll(
  ctx: CallerActionContext, primary: Row, rows: Row[], mode: "delete" | "settle", removed?: (row: Row) => Promise<unknown>,
): Promise<{ kept: Row[]; reason?: string }> {
  if (!rows.every(madeHere)) return { kept: rows, reason: "Another copy of Tokamaq made these worktrees." };
  if (primary.cleanup && rows.includes(primary)) {
    for (const row of rows) if (!await isSettled(ctx, row).catch(() => false)) return { kept: rows };
    const result = await runCommand(ctx, primary.cleanup, join(primary.path, primary.prefix), workspaceEnv(primary))
      .catch((cause: unknown) => ({ ok: false, output: errorText(cause) }));
    if (!result.ok) return { kept: rows, reason: `The project’s cleanup command failed, so the worktrees stay. ${result.output.split("\n").at(-1) ?? ""}`.trim() };
  }
  for (const row of rows) {
    const others = await otherLocations(ctx, row).catch(() => undefined);
    if (!others || !await canRemoveWorktree(ctx, row, others)) return { kept: rows };
  }
  const kept: Row[] = [];
  for (const row of rows) {
    if (await removeWorktree(ctx, row, await otherLocations(ctx, row), mode).catch(() => false)) await removed?.(row);
    else kept.push(row);
  }
  // Only ever an empty folder.
  if (!kept.length && primary.workspace) await rmdir(primary.workspace).catch(() => {});
  return { kept };
}

export const locate = runner.action({
  args: { ...threadArgs, path: v.string() },
  handler: (ctx, { threadId, path }) => serial(threadId, async () => {
    const row = await requireWorktree(ctx, threadId);
    const found = await locateWorktree(ctx, row, path);
    const relocated = { ...row, path: found };
    await checkLocation(ctx, relocated);
    await ensureThreadFolder(relocated);
    await repairWorktree(ctx, row, found);
    if (!await matchesWorktree(ctx, found, row)) throw new Error(MISSING_WORKTREE);
    await ctx.runMutation(internal["worktree-data"].relocate, { threadId, previousPath: row.path, folder: found });
    return found;
  }),
});

export async function checkTurnWorktree(ctx: CallerActionContext, threadId: Id<"threads">, folder: string) {
  const thread = await ctx.runQuery(chat.getThread, { threadId });
  if (thread?.localFolder !== "worktree" || thread.createdBy !== ctx.auth.user.id || thread.folderDevice !== ctx.auth.device.id)
    return;
  return serial(threadId, async () => {
    const rows = await allWorktrees(ctx, threadId);
    const row = rows.find((item) => !item.extra);
    const ready = async () => {
      for (const item of rows) if (await checkedState(ctx, item) !== "ready") return false;
      return true;
    };
    if (!row || !await ready() || !await isThreadFolder(ctx, row, folder))
      return fail("WorktreeUnavailable", {
        reason: rows.some((item) => item.state === "provisioning")
          ? "This thread’s worktree isn’t ready. Retry in the thread header."
          : MISSING_WORKTREE,
      });
  });
}

async function isThreadFolder(ctx: CallerActionContext, row: Row, folder: string) {
  if (!samePath(folder, join(row.path, row.prefix))) return false;
  const found = await repository(ctx, folder).catch(() => undefined);
  return found?.prefix === row.prefix && samePath(await realpath(found.root), await realpath(row.path));
}

export async function closeWorktree(ctx: CallerActionContext, threadId: Id<"threads">) {
  return serial(threadId, async () => {
    const rows = (await allWorktrees(ctx, threadId)).filter((row) => row.pendingCleanup);
    const [primary] = rows;
    if (!primary) return;
    // A worktree already removed after Settle has nothing left to keep.
    const present = primary.workspace ? rows.filter((row) => row.state === "ready") : rows;
    const { kept, reason } = await removeAll(ctx, primary, present, "delete").catch(() => ({ kept: present, reason: undefined }));
    for (const row of rows.filter(madeHere))
      await checkRepository(ctx, row).then(() => deleteSnapshots(ctx, { root: row.repoRoot, threadId })).catch(() => {});
    await ctx.runMutation(internal["worktree-data"].forget, { threadId });
    if (!kept.length) return { warning: undefined };
    const where = primary.workspace && kept.length > 1 ? `worktrees at ${primary.workspace}` : `worktree at ${kept[0]!.path}`;
    return { warning: `${reason ? reason + " " : ""}Kept the ${where} and branch ${kept[0]!.branch}.` };
  });
}

export const cleanupPending = runner.action({
  handler: async (ctx) => {
    const warnings: string[] = [];
    for (const threadId of await ctx.runQuery(api["worktree-data"].pending, {})) {
      const result = await closeWorktree(ctx, threadId);
      if (result?.warning) warnings.push(result.warning);
    }
    return warnings;
  },
});
