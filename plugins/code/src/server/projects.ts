import { createFunctions, v } from "@tokamaq/sdk";
import schema from "./schema";

const { mutation, query } = createFunctions(schema);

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
  },
  handler: async (ctx, { name, badge, color, repos }) => {
    const trimmed = name.trim();
    if (!trimmed) throw new Error("Project name is required.");
    const cleanedRepos = [...new Set(repos.map((r) => r.trim().replace(/[\\/]+$/, "")).filter(Boolean))];
    if (!cleanedRepos.length) throw new Error("Add at least one repository folder.");
    const normalizedBadge = (badge?.trim() || deriveBadge(trimmed)).slice(0, 2).toUpperCase();
    const normalizedColor = color && (PROJECT_COLORS as readonly string[]).includes(color) ? color : "purple";
    return ctx.db.insert("projects", {
      userId: ctx.auth.user.id,
      deviceId: ctx.auth.device.id,
      name: trimmed,
      badge: normalizedBadge,
      color: normalizedColor,
      repos: cleanedRepos,
      createdAt: Date.now(),
    });
  },
});

export const update = mutation({
  args: {
    projectId: v.id("projects"),
    name: v.optional(v.string()),
    badge: v.optional(v.string()),
    color: v.optional(v.string()),
    repos: v.optional(v.array(v.string())),
  },
  handler: async (ctx, { projectId, name, badge, color, repos }) => {
    const row = await ctx.db.get(projectId);
    if (!row || row.userId !== ctx.auth.user.id || row.deviceId !== ctx.auth.device.id) {
      throw new Error("Project not found.");
    }
    const patch: Partial<{ name: string; badge: string; color: string; repos: string[] }> = {};
    if (name !== undefined && name.trim()) patch.name = name.trim();
    if (badge !== undefined && badge.trim()) patch.badge = badge.trim().slice(0, 2).toUpperCase();
    if (color !== undefined && (PROJECT_COLORS as readonly string[]).includes(color)) patch.color = color;
    if (repos !== undefined) {
      patch.repos = [...new Set(repos.map((r) => r.trim().replace(/[\\/]+$/, "")).filter(Boolean))];
    }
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
