import { createFunctions, v } from "@tokamaq/sdk";
import schema from "./schema";

const { internalQuery, mutation, query } = createFunctions(schema);

function repoDisplayName(folder: string): string {
  const cleaned = folder.replace(/[\\/]+$/, "");
  const parts = cleaned.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] || cleaned;
}

export const list = query({
  args: { threadId: v.id("threads") },
  handler: async (ctx, { threadId }) => {
    const rows = await ctx.db
      .query("threadRepos")
      .withIndex("by_caller_thread", (q) =>
        q.eq("userId", ctx.auth.user.id).eq("deviceId", ctx.auth.device.id).eq("threadId", threadId),
      )
      .collect();
    return rows
      .sort((a, b) => a.addedAt - b.addedAt)
      .map(({ _id, path: repoPath, name, addedAt }) => ({ _id, path: repoPath, name, addedAt }));
  },
});

export const ownList = internalQuery({
  args: { threadId: v.id("threads") },
  handler: async (ctx, { threadId }) => {
    const rows = await ctx.db
      .query("threadRepos")
      .withIndex("by_caller_thread", (q) =>
        q.eq("userId", ctx.auth.user.id).eq("deviceId", ctx.auth.device.id).eq("threadId", threadId),
      )
      .collect();
    return rows
      .sort((a, b) => a.addedAt - b.addedAt)
      .map(({ path: repoPath, name }) => ({ path: repoPath, name }));
  },
});

export const attach = mutation({
  args: { threadId: v.id("threads"), path: v.string() },
  handler: async (ctx, { threadId, path: rawPath }) => {
    const cleaned = rawPath.trim().replace(/[\\/]+$/, "");
    if (!cleaned) throw new Error("Choose a repository folder path.");
    const existing = await ctx.db
      .query("threadRepos")
      .withIndex("by_caller_thread", (q) =>
        q.eq("userId", ctx.auth.user.id).eq("deviceId", ctx.auth.device.id).eq("threadId", threadId),
      )
      .collect();
    if (existing.some((row) => row.path === cleaned)) return;
    await ctx.db.insert("threadRepos", {
      threadId,
      userId: ctx.auth.user.id,
      deviceId: ctx.auth.device.id,
      path: cleaned,
      name: repoDisplayName(cleaned),
      addedAt: Date.now(),
    });
  },
});

export const detach = mutation({
  args: { threadId: v.id("threads"), path: v.string() },
  handler: async (ctx, { threadId, path: rawPath }) => {
    const cleaned = rawPath.trim().replace(/[\\/]+$/, "");
    const rows = await ctx.db
      .query("threadRepos")
      .withIndex("by_caller_thread", (q) =>
        q.eq("userId", ctx.auth.user.id).eq("deviceId", ctx.auth.device.id).eq("threadId", threadId),
      )
      .collect();
    for (const row of rows) {
      if (row.path === cleaned) await ctx.db.delete(row._id);
    }
  },
});
