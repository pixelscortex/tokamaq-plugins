import { action, fail, isFailure, provide, type CallerActionContext, type Id } from "@tokamaq/sdk";
import * as ai from "plugin:ai/contracts";
import { threadDeletedLocal, type DeletedThread } from "plugin:chat/contracts";
import { api as chat } from "plugin:chat/server";
import { folderHooks } from "../contracts";
import { AFTER_SNAPSHOT_WARNING, deleteSnapshots, repository, snapshot } from "../local/git";
import { ensureAfter, pruneSnapshots, trackSnapshots } from "../local/snapshots";
import { BEFORE_NOT_SAVED } from "../shared/text";
import { resolveThreadRepos } from "./repos";
import { checkTurnWorktree, closeWorktree } from "./worktrees";

const NOT_READY = "Couldn't bring this folder to the newest code version.";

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
    note: action({
      on: "caller",
      handler: async (ctx, turn: ai.TurnInfo) => {
        const repos = await resolveThreadRepos(ctx, turn.threadId).catch(() => []);
        if (repos.length < 2) return undefined;
        const lines = repos.map((repo) =>
          `- ${repo.name} (${repo.path})${repo.primary ? " [primary]" : ""}${repo.branch ? ` · ${repo.branch}` : ""}`,
        );
        return `Attached repositories for this thread:\n${lines.join("\n")}`;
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

export const cleanup = provide(threadDeletedLocal, {
  after: action({
    on: "caller",
    handler: async (ctx, { threadId, folder, folderOrigin }: DeletedThread) => {
      if (folderOrigin) {
        const closed = await closeWorktree(ctx, threadId);
        if (closed) return closed.warning;
      }
      if (!folder) return;
      const repo = await repository(ctx, folder);
      if (repo) await deleteSnapshots(ctx, { ...repo, threadId });
    },
  }),
});

/** Recheck this device's recorded repositories when its Runner becomes available. */
export const prune = action({
  on: "caller",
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
