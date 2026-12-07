import { createFunctions, v, type AuthContext, type DatabaseReader, type Id, type ModelFromSchema } from "@tokamaq/sdk";
import { api as chat } from "plugin:chat/server";
import schema, { worktreeFields, worktreeState } from "./schema";

type Model = ModelFromSchema<typeof schema>;
// Hosted Runners relay public functions; each read and write is scoped to the calling device.
const { mutation, query } = createFunctions(schema);
const threadArgs = { threadId: v.id("threads") };

function callerRow(db: DatabaseReader<Model>, auth: AuthContext, threadId: Id<"threads">) {
  return db.query("worktrees").withIndex("by_caller", (q) =>
    q.eq("userId", auth.user.id).eq("deviceId", auth.device.id).eq("threadId", threadId)).first();
}

export const get = query({
  args: threadArgs,
  handler: ({ db, auth }, { threadId }) => callerRow(db, auth, threadId),
});

export const begin = mutation({
  args: { text: v.string(), folderOrigin: v.string(), worktree: v.object(worktreeFields) },
  handler: async (ctx, { text, folderOrigin, worktree }) => {
    if (!/^tokamaq\/[a-z0-9][a-z0-9-]{0,31}-[a-f0-9]{4}$/.test(worktree.branch) ||
        !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(worktree.baseCommit))
      throw new Error("Invalid worktree branch or base commit.");
    const started = await ctx.runMutation(chat.startThread, {
      text, folderOrigin, folder: { kind: "chosen", path: worktree.path },
    });
    const row = {
      ...worktree,
      threadId: started.threadId,
      userId: ctx.auth.user.id,
      deviceId: ctx.auth.device.id,
      state: "provisioning" as const,
      createdAt: Date.now(),
    };
    await ctx.db.insert("worktrees", row);
    return { ...started, row };
  },
});

export const update = mutation({
  args: { ...threadArgs, previousPath: v.string(), path: v.optional(v.string()), state: worktreeState },
  handler: async (ctx, { threadId, previousPath, path, state }) => {
    const { db, auth } = ctx;
    const row = await callerRow(db, auth, threadId);
    if (!row || row.path !== previousPath) throw new Error("The worktree changed. Try again.");
    if (path !== undefined && path !== row.path)
      await ctx.runMutation(chat.relocateFolder, { threadId, previousPath, path });
    await db.patch(row._id, { state, ...(path === undefined ? {} : { path }) });
    return null;
  },
});

export const forget = mutation({
  args: threadArgs,
  handler: async (ctx, { threadId }) => {
    const { db, auth } = ctx;
    const row = await callerRow(db, auth, threadId);
    if (row && !await ctx.runQuery(chat.getThread, { threadId })) await db.delete(row._id);
    return null;
  },
});
