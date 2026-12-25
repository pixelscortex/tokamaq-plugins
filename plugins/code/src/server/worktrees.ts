/// <reference types="node" />
import { realpath } from "node:fs/promises";
import { runner, fail, pluginOnly, type CallerActionContext, type Id, v } from "@tokamaq/sdk";
import { primaryRoot } from "./repos";
import { api as chat } from "plugin:chat/server";
import { currentBranch } from "../local/changes";
import { deleteSnapshots, folderPath, repository } from "../local/git";
import { isFullLocalPath, join, samePath } from "../local/paths";
import {
  addWorktree, baseCommit, branchTaken, checkRepository, checkWorktreeLocation, ensureThreadFolder, existingPath, inspectFolder,
  locateWorktree, matchesWorktree, MISSING_WORKTREE, removeWorktree, repairWorktree, repositoryDigest, restoreWorktree,
} from "../local/worktrees";
import { api } from "./_generated/api";
import { internal } from "./_generated/internal";

const threadArgs = { threadId: v.id("threads") };
type Row = NonNullable<Awaited<ReturnType<typeof getWorktree>>>;

function getWorktree(ctx: CallerActionContext, threadId: Id<"threads">) {
  return ctx.runQuery(api["worktree-data"].get, { threadId });
}

function otherLocations(ctx: CallerActionContext, threadId: Id<"threads">) {
  return ctx.runQuery(api["worktree-data"].otherLocations, { threadId });
}

async function checkLocation(ctx: CallerActionContext, row: Pick<Row, "path" | "repoRoot" | "threadId">) {
  await checkWorktreeLocation(row.path, row.repoRoot, await otherLocations(ctx, row.threadId));
}

type State = "provisioning" | "ready" | "missing";

const pending = new Map<string, Promise<unknown>>();

async function serial<T>(threadId: string, operation: () => Promise<T>): Promise<T> {
  const turn = (pending.get(threadId) ?? Promise.resolve()).catch(() => {}).then(operation);
  pending.set(threadId, turn);
  try {
    return await turn;
  } finally {
    if (pending.get(threadId) === turn) pending.delete(threadId);
  }
}

export const inspect = runner.action({
  args: { folder: v.string() },
  async handler(ctx, { folder }) {
    try {
      return await inspectFolder(ctx, folder);
    } catch (cause) {
      return fail("GitInspectionFailed", { reason: errorText(cause) });
    }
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
    return startWorktree(ctx, { folder, text }, true, delegatedBy);
  },
}));

async function startWorktree(
  ctx: CallerActionContext, { folder, text, baseRef }: { folder: string; text: string; baseRef?: string },
  delegated = false,
  delegatedBy?: { id: string; name: string },
) {
  const repo = await inspectFolder(ctx, folder);
  if (!repo) return null;
  const data = process.env.TOKAMAQ_APP_DATA_DIR;
  if (!data || !isFullLocalPath(data)) throw new Error("This device did not provide an app data folder.");
  const ref = baseRef?.trim() || repo.baseRef;
  const commit = delegated || (!baseRef?.trim() && ref === "HEAD") ? repo.head : await baseCommit(ctx, repo.repoRoot, ref);
  const folderOrigin = folderPath(folder);
  const seed = {
    text, dataRoot: folderPath(data), repoRoot: repo.repoRoot, gitCommonDir: repo.gitCommonDir,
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

function checkReservation(row: Pick<Row, "dataRoot" | "digest" | "repoRoot">) {
  if (!samePath(row.dataRoot, process.env.TOKAMAQ_APP_DATA_DIR ?? "") || row.digest !== repositoryDigest(row.repoRoot))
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
    const row = await callerWorktree(ctx, threadId);
    if (!row) return null;
    const state = await checkedState(ctx, row);
    const branch = state === "ready" ? await currentBranch(ctx, { root: row.path, prefix: "" }) : row.branch;
    return { state, branch, path: row.path };
  }),
});

export const cleanSettled = runner.action({
  args: threadArgs,
  handler: (ctx, { threadId }) => serial(threadId, async () => {
    const row = await requireWorktree(ctx, threadId);
    const thread = await ctx.runQuery(chat.getThread, { threadId });
    if (!thread?.archived || thread.localFolder !== "worktree" || thread.createdBy !== ctx.auth.user.id ||
        thread.folderDevice !== ctx.auth.device.id || row.state !== "ready")
      throw new Error("Only the creator can clean up a settled worktree on its original device.");
    const messages = await ctx.runQuery(chat.listMessages, { threadId });
    if (messages.some((message) => message.status === "streaming" || message.status === "queued"))
      throw new Error("Wait until the thread has finished working.");
    if (!await removeWorktree(ctx, row, await otherLocations(ctx, threadId), "settle"))
      throw new Error("Worktree kept. Check for local files, a moved folder, a different branch or an unfinished Git operation.");
    await mark(ctx, row, "missing");
    return null;
  }),
});

export const restore = runner.action({
  args: threadArgs,
  handler: (ctx, { threadId }) => serial(threadId, async () => {
    const row = await requireWorktree(ctx, threadId);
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
    return null;
  }),
});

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
    const row = await getWorktree(ctx, threadId);
    if (!row || await checkedState(ctx, row) !== "ready" || !await isThreadFolder(ctx, row, folder))
      return fail("WorktreeUnavailable", {
        reason: row?.state === "provisioning"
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
    const row = await getWorktree(ctx, threadId);
    if (!row?.pendingCleanup) return;
    const removed = await otherLocations(ctx, threadId).then((others) => removeWorktree(ctx, row, others)).catch(() => false);
    await checkRepository(ctx, row).then(() => deleteSnapshots(ctx, { root: row.repoRoot, threadId })).catch(() => {});
    await ctx.runMutation(internal["worktree-data"].forget, { threadId });
    return { warning: removed ? undefined : `Kept the worktree at ${row.path} and branch ${row.branch}.` };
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
