import { createRunner, v } from "@tokamaq/sdk";
import schema, { projectWorkspace } from "./schema";

const { internalMutation, mutation, query } = createRunner(schema);

export const PROJECT_COLORS = ["purple", "teal", "blue", "amber", "rose", "green"] as const;
export type ProjectColor = (typeof PROJECT_COLORS)[number];

export function deriveBadge(name: string): string {
  const words = name
    .trim()
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean);
  if (words.length >= 2) {
    return (words[0]![0]! + words[1]![0]!).toUpperCase();
  }
  const single = words[0] ?? "PR";
  return single.slice(0, 2).toUpperCase();
}

const cleanPath = (path: string) => path.trim().replace(/[\\/]+$/, "");
const cleanPaths = (paths: readonly string[]) => [...new Set(paths.map(cleanPath).filter(Boolean))];

export const list = query({
  handler: async (ctx) => {
    const rows = await ctx.db
      .query("projects")
      .withIndex("by_caller", (q) => q.eq("userId", ctx.auth.user.id).eq("deviceId", ctx.auth.device.id))
      .collect();
    return rows.sort((a, b) => a.createdAt - b.createdAt);
  },
});

export const create = mutation({
  args: {
    name: v.string(),
    badge: v.optional(v.string()),
    color: v.optional(v.string()),
    repos: v.array(v.string()),
    remotes: v.optional(v.array(v.object({ path: v.string(), remote: v.string() }))),
  },
  handler: async (ctx, { name, badge, color, repos, remotes }) => {
    const trimmed = name.trim();
    if (!trimmed) throw new Error("Project name is required.");
    const cleanedRepos = cleanPaths(repos);
    if (!cleanedRepos.length) throw new Error("Add at least one repository folder.");
    const copies = (remotes ?? []).map(({ path, remote }) => ({ path: cleanPath(path), remote }))
      .filter(({ path }) => cleanedRepos.includes(path));
    const normalizedBadge = (badge?.trim() || deriveBadge(trimmed)).slice(0, 2).toUpperCase();
    const normalizedColor = color && (PROJECT_COLORS as readonly string[]).includes(color) ? color : "purple";
    return ctx.db.insert("projects", {
      userId: ctx.auth.user.id,
      deviceId: ctx.auth.device.id,
      name: trimmed,
      badge: normalizedBadge,
      color: normalizedColor,
      repos: cleanedRepos,
      ...(copies.length > 0 && { repoOptions: copies }),
      createdAt: Date.now(),
    });
  },
});

export const updateArgs = {
  projectId: v.id("projects"),
  name: v.optional(v.string()),
  badge: v.optional(v.string()),
  color: v.optional(v.string()),
  repos: v.optional(v.array(v.string())),
  /** One repository's options; an empty value goes back to the default. */
  repo: v.optional(v.object({
    path: v.string(), baseRef: v.optional(v.string()), setup: v.optional(v.string()),
    remote: v.optional(v.string()), localFolder: v.optional(v.string()),
  })),
  workspace: v.optional(projectWorkspace),
  cleanup: v.optional(v.string()),
  branchNames: v.optional(v.string()),
  /** The repositories the last thread used, offered again for the next one. */
  lastRepos: v.optional(v.array(v.string())),
};

/** `project-settings:update` is the way in: it can tell an agent's call from a person's. */
export const update = internalMutation({
  args: updateArgs,
  handler: async (ctx, { projectId, name, badge, color, repos, repo, workspace, cleanup, branchNames, lastRepos }) => {
    const row = await ctx.db.get(projectId);
    if (!row || row.userId !== ctx.auth.user.id || row.deviceId !== ctx.auth.device.id) {
      throw new Error("Project not found.");
    }
    const patch: Partial<Omit<typeof row, "_id" | "_creationTime">> = {};
    if (name !== undefined && name.trim()) patch.name = name.trim();
    if (badge !== undefined && badge.trim()) patch.badge = badge.trim().slice(0, 2).toUpperCase();
    if (color !== undefined && (PROJECT_COLORS as readonly string[]).includes(color)) patch.color = color;
    if (repos !== undefined) {
      patch.repos = cleanPaths(repos);
      if (!patch.repos.length) throw new Error("A project needs at least one repository.");
      // A project without options has no such field, and a patch cannot write undefined.
      if (row.repoOptions) patch.repoOptions = row.repoOptions.filter((item) => patch.repos!.includes(item.path));
    }
    if (repo) {
      const path = cleanPath(repo.path);
      if (!(patch.repos ?? row.repos).includes(path)) throw new Error("This repository is not in the project.");
      const options = patch.repoOptions ?? row.repoOptions ?? [];
      const known = options.find((item) => item.path === path);
      const baseRef = (repo.baseRef ?? known?.baseRef ?? "").trim();
      const setup = (repo.setup ?? known?.setup ?? "").trim();
      const remote = repo.remote ?? known?.remote;
      const localFolder = repo.localFolder ?? known?.localFolder;
      const saved = {
        ...(baseRef && { baseRef }), ...(setup && { setup }), ...(remote && { remote }), ...(localFolder && { localFolder }),
      };
      patch.repoOptions = [
        ...options.filter((item) => item.path !== path),
        ...(Object.keys(saved).length ? [{ path, ...saved }] : []),
      ];
    }
    if (workspace !== undefined) patch.workspace = workspace;
    if (cleanup !== undefined) patch.cleanup = cleanup.trim();
    if (branchNames !== undefined) patch.branchNames = branchNames.trim().slice(0, 300);
    if (lastRepos !== undefined) patch.lastRepos = cleanPaths(lastRepos).filter((path) => (patch.repos ?? row.repos).includes(path));
    if (Object.keys(patch).length) await ctx.db.patch(projectId, patch);
  },
});

export const remove = mutation({
  args: { projectId: v.id("projects") },
  handler: async (ctx, { projectId }) => {
    const row = await ctx.db.get(projectId);
    if (!row || row.userId !== ctx.auth.user.id || row.deviceId !== ctx.auth.device.id) return;
    await ctx.db.delete(projectId);
  },
});
