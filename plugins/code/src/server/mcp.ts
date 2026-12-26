import { mcp } from "@tokamaq/sdk";
import { api } from "./_generated/api";

export const tools = mcp.register({
  changes__diff: api.changes.diff,
  files__tree: api.files.tree,
  files__read: api.files.read,
  repos__summary: api.repos.summary,
  worktrees__nameBranch: api.worktrees.nameBranch,
});
