import { runner, v, action, fail, isFailure, provide, type CallerActionContext, type Id } from "@tokamaq/sdk";
import * as ai from "plugin:ai/contracts";
import { api } from "./_generated/api";
import { internal } from "./_generated/internal";
import { joinWorktreePath } from "../shared/worktree-path";
import { localCheckout, threadDeletedLocal, type DeletedThread } from "plugin:chat/contracts";
import { api as chat } from "plugin:chat/server";
import { folderHooks } from "../contracts";
import { AFTER_SNAPSHOT_WARNING, deleteSnapshots, repository, snapshot } from "../local/git";
import { ensureAfter, pruneSnapshots, trackSnapshots } from "../local/snapshots";
import { BEFORE_NOT_SAVED } from "../shared/text";
import { resolveThreadRepos } from "./repos";
import { checkTurnWorktree, closeWorktree } from "./worktrees";

const NOT_READY = "Couldn't bring this folder to the newest code version.";

const NAME_THREAD =
  "This thread has no short name yet. If you have Tokamaq's chat__threads__name tool, call it once now with 2 to 5 words " +
  "that say what the work is. Don't mention the name in your reply.";

/** Asked until the agent has chosen a name, so the branch says what the work is and not when it began. */
async function branchNote(ctx: CallerActionContext, threadId: Id<"threads">, projectId?: string) {
  const rows = await ctx.runQuery(api["worktree-data"].all, { threadId });
  const [primary] = rows;
  if (!primary?.workspace || primary.pendingCleanup || rows.some((row) => row.branchNamed || row.state !== "ready")) return;
  const project = projectId && (await ctx.runQuery(api.projects.list, {})).find((row) => row._id === projectId);
  const rule = project && project.branchNames
    ? `Follow this project's rule for branch names: ${project.branchNames}`
    : "Follow the repository's own rule for branch names if it has one, otherwise use a short name like fix/safe-reload.";
  return `This thread's branch still has a temporary name (${primary.branch}). If you have Tokamaq's code__worktrees__nameBranch ` +
    `tool, call it once now with a name that says what the work is. ${rule} Don't mention the branch name in your reply.`;
}

async function prepareFolder(ctx: CallerActionContext, turn: ai.TurnInfo) {
  let unavailable = false;
  const missed = () => { unavailable = true; };
  try {
    const providers = await folderHooks.list(ctx, {
      signal: turn.signal, onUnavailable: missed, onIncompatible: missed,
    });
    if (unavailable) return fail("NotCaughtUp", { reason: NOT_READY });
    for (const provider of providers) {
      const result = await provider.prepare?.(turn);
      if (!isFailure(result)) continue;
      const data = result.data;
      const reason = data && typeof data === "object" && "reason" in data && typeof data.reason === "string"
        ? data.reason : NOT_READY;
      return fail(result.kind, { reason });
    }
  } catch {
    return fail("NotCaughtUp", { reason: NOT_READY });
  }
}

export const snapshotHooks = provide(
  ai.turnHooks,
  {
    afterTimeoutNotice: AFTER_SNAPSHOT_WARNING,
    context: action({
      on: "caller",
      handler: async (ctx, turn: ai.TurnInfo) => {
        const repos = await resolveThreadRepos(ctx, turn.threadId);
        if (!repos.length) return undefined;
        const lines = repos.map((repo) =>
          `- ${repo.name} (${repo.path})${repo.primary ? " [primary]" : ""}${repo.branch ? ` · ${repo.branch}` : ""}`,
        );
        const worktrees = (await ctx.runQuery(api["worktree-data"].all, { threadId: turn.threadId }))
          .filter((row) => row.workspace && !row.pendingCleanup);
        const setup = worktrees.flatMap((row) => row.setup && row.setupState !== "done"
          ? [`The setup command for ${row.name} ${row.setupState === "failed" ? "failed" : "has not run"} here: ${row.setup}`] : []);
        return [
          `Attached repositories for this thread:\n${lines.join("\n")}`,
          ...(worktrees.length ? ["Each one is this thread's own Git worktree. Work here, not in the original folders."] : []),
          ...setup,
        ].join("\n");
      },
    }),
    note: action({
      on: "caller",
      handler: async (ctx, turn: ai.TurnInfo) => {
        const thread = await ctx.runQuery(chat.getThread, { threadId: turn.threadId });
        if (thread?.scope?.surface !== "code" && !thread?.localFolder) return;
        const notes = [
          await ctx.runQuery(chat.unnamed, { threadId: turn.threadId }) ? NAME_THREAD : undefined,
          await branchNote(ctx, turn.threadId, thread?.scope?.projectId),
        ].filter(Boolean);
        if (notes.length) return notes.join("\n");
      },
    }),
    before: action({
      on: "caller",
      handler: async (ctx, turn: ai.TurnInfo) => {
        try {
          const unavailable = await checkTurnWorktree(ctx, turn.threadId, turn.folder);
          if (unavailable) return unavailable;
          const preparation = await prepareFolder(ctx, turn);
          if (preparation) return preparation;
          const repo = await repository(ctx, turn.folder, turn.signal);
          if (!repo) return;
          const target = { ...repo, ...turn };
          await trackSnapshots(ctx, { ...repo, threadId: turn.threadId, turnId: turn.turnId });
          await snapshot(ctx, target, "before");
          if (await cleanedIfDeleted(ctx, target))
            return fail("ThreadDeleted", { reason: "The thread was deleted before the agent could start." });
        } catch (cause) {
          // A turn reason is stored by ai. Keep repository paths and Git output local.
          const step = cause instanceof Error && /^Git could not ([a-z-]+):/.exec(cause.message)?.[1];
          return fail("NotSaved", {
            reason: step ? `${BEFORE_NOT_SAVED} (git ${step} failed).` : `${BEFORE_NOT_SAVED}.`,
          });
        }
      },
    }),
    after: action({
      on: "caller",
      handler: async (ctx, turn: ai.TurnInfo) => {
        try {
          const saved = await ensureAfter(ctx, turn);
          if (saved) await cleanedIfDeleted(ctx, { ...turn, root: saved.root });
        } catch (cause) {
          throw new Error(AFTER_SNAPSHOT_WARNING, { cause });
        }
      },
    }),
  },
  // This notice is also in the manifest, for when the Code process cannot answer.
  { unavailable: "Couldn't save this turn's code" },
);

export const checkout = provide(localCheckout, {
  worktree: runner.action({
    args: { threadId: v.id("threads") },
    async handler(ctx, { threadId }) {
      const row = await ctx.runQuery(api["worktree-data"].get, { threadId });
      if (!row || row.pendingCleanup) return null;
      return { path: joinWorktreePath(row.path, row.prefix), origin: joinWorktreePath(row.repoRoot, row.prefix) };
    },
  }),
  bind: runner.action({
    args: { threadId: v.id("threads"), path: v.string() },
    handler: (ctx, input) => ctx.runMutation(internal["repo-data"].bind, input),
  }),
});

export const cleanup = provide(threadDeletedLocal, {
  after: action({
    on: "caller",
    handler: async (ctx, { threadId, folder }: DeletedThread) => {
      await ctx.runMutation(internal["worktree-data"].queueCleanup, { threadId });
      const closed = await closeWorktree(ctx, threadId);
      if (closed) return closed.warning;
      if (!folder) return;
      const repo = await repository(ctx, folder);
      if (repo) await deleteSnapshots(ctx, { ...repo, threadId });
    },
  }),
});

/** Recheck this device's recorded repositories when its Runner becomes available. */
export const prune = runner.action({
  handler: async (ctx) => {
    await pruneSnapshots(ctx);
    return null;
  },
});

// A running turn can publish a ref after the delete hook lists the refs.
// Check the committed deletion after publishing so the last writer cleans up.
async function cleanedIfDeleted(
  ctx: CallerActionContext,
  target: { root: string; threadId: Id<"threads">; signal: CallerActionContext["signal"] },
): Promise<boolean> {
  if (await ctx.runQuery(chat.getThread, { threadId: target.threadId })) return false;
  await deleteSnapshots(ctx, target, target.signal);
  return true;
}
