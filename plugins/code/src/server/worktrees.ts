/// <reference types="node" />
import { action, fail, type CallerActionContext, type Id, v } from "@tokamaq/sdk";
import { api as chat } from "plugin:chat/server";
import { deleteSnapshots } from "../local/git";
import { isFullLocalPath, samePath } from "../local/paths";
import {
  addWorktree, baseCommit, inspectFolder, locateWorktree, matchesWorktree, MISSING_WORKTREE,
  removeWorktree, restoreWorktree, worktreeTarget, type Worktree,
} from "../local/worktrees";
import { api } from "./_generated/api";

const threadArgs = { threadId: v.id("threads") };
type Row = Worktree & {
  threadId: Id<"threads">;
  state: "provisioning" | "ready" | "missing";
};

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

export const inspect = action({
  on: "caller",
  args: { folder: v.string() },
  handler: (ctx, { folder }) => inspectFolder(ctx, folder),
});

export const start = action({
  on: "caller",
  args: { folder: v.string(), text: v.string(), baseRef: v.optional(v.string()) },
  handler: async (ctx, { folder, text, baseRef }) => {
    const repo = await inspectFolder(ctx, folder);
    if (!repo) return null;
    const data = process.env.TOKAMAQ_APP_DATA_DIR;
    if (!data || !isFullLocalPath(data)) throw new Error("This device did not provide an app data folder.");
    const ref = baseRef?.trim() || repo.baseRef;
    const commit = await baseCommit(ctx, repo.repoRoot, ref, !baseRef?.trim() && ref === "HEAD");
    const target = worktreeTarget(data, repo.repoRoot, text, crypto.randomUUID());
    const { threadId, messageId, row } = await ctx.runMutation(api["worktree-data"].begin, {
      text, folderOrigin: folder,
      worktree: { ...target, repoRoot: repo.repoRoot, gitCommonDir: repo.gitCommonDir, baseRef: ref, baseCommit: commit },
    });
    const result = { threadId, messageId, folder: target.path, folderOrigin: folder };
    try {
      await serial(threadId, () => provision(ctx, row));
      return result;
    } catch (cause) {
      return { ...result, warning: `Couldn't create the worktree: ${errorText(cause)}` };
    }
  },
});

function errorText(cause: unknown) {
  return cause instanceof Error ? cause.message : String(cause);
}

function mark(ctx: CallerActionContext, row: Row, state: Row["state"], path?: string) {
  return ctx.runMutation(api["worktree-data"].update, {
    threadId: row.threadId, previousPath: row.path, state, ...(path === undefined ? {} : { path }),
  });
}

async function provision(ctx: CallerActionContext, row: Row) {
  await addWorktree(ctx, row);
  await mark(ctx, row, "ready");
}

async function callerWorktree(ctx: CallerActionContext, threadId: Id<"threads">) {
  if ((await ctx.runQuery(chat.callerFolder, { threadId }))?.kind !== "creator") return null;
  return ctx.runQuery(api["worktree-data"].get, { threadId });
}

async function requireWorktree(ctx: CallerActionContext, threadId: Id<"threads">) {
  const row = await callerWorktree(ctx, threadId);
  if (!row) throw new Error("This thread has no worktree on this device.");
  return row;
}

async function checkedState(ctx: CallerActionContext, row: Row): Promise<Row["state"]> {
  if (row.state === "provisioning") return row.state;
  const state = await matchesWorktree(ctx, row.path, row) ? "ready" : "missing";
  if (state !== row.state) await mark(ctx, row, state);
  return state;
}

export const status = action({
  on: "caller",
  args: threadArgs,
  handler: (ctx, { threadId }) => serial(threadId, async () => {
    const row = await callerWorktree(ctx, threadId);
    if (!row) return null;
    return { state: await checkedState(ctx, row), branch: row.branch, path: row.path };
  }),
});

export const restore = action({
  on: "caller",
  args: threadArgs,
  handler: (ctx, { threadId }) => serial(threadId, async () => {
    const row = await requireWorktree(ctx, threadId);
    if (row.state === "provisioning") await provision(ctx, row);
    else {
      await restoreWorktree(ctx, row);
      await mark(ctx, row, "ready");
    }
    return null;
  }),
});

export const locate = action({
  on: "caller",
  args: { ...threadArgs, path: v.string() },
  handler: (ctx, { threadId, path }) => serial(threadId, async () => {
    const row = await requireWorktree(ctx, threadId);
    const found = await locateWorktree(ctx, row, path);
    await mark(ctx, row, "ready", found);
    return found;
  }),
});

export async function checkTurnWorktree(ctx: CallerActionContext, threadId: Id<"threads">, folder: string) {
  const thread = await ctx.runQuery(chat.getThread, { threadId });
  if (!thread?.folderOrigin || thread.createdBy !== ctx.auth.user.id || thread.folderDevice !== ctx.auth.device.id)
    return;
  return serial(threadId, async () => {
    const row = await ctx.runQuery(api["worktree-data"].get, { threadId });
    if (!row || await checkedState(ctx, row) !== "ready" || !samePath(folder, row.path))
      return fail("WorktreeUnavailable", {
        reason: row?.state === "provisioning"
          ? "This thread’s worktree isn’t ready. Retry in the thread header."
          : MISSING_WORKTREE,
      });
  });
}

export async function closeWorktree(ctx: CallerActionContext, threadId: Id<"threads">) {
  return serial(threadId, async () => {
    const row = await ctx.runQuery(api["worktree-data"].get, { threadId });
    if (!row) return;
    await deleteSnapshots(ctx, { root: row.repoRoot, threadId });
    const removed = await removeWorktree(ctx, row);
    await ctx.runMutation(api["worktree-data"].forget, { threadId });
    return { warning: removed ? undefined : `Kept the worktree at ${row.path} and branch ${row.branch}.` };
  });
}
