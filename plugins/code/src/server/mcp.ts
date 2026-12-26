import { mcp } from "plugin:mcp/contracts";
import { api } from "./_generated/api";

export const tools = mcp.register({
  changes__diff: {
    description: "Review files, change counts and a bounded diff for a turn in this thread.",
    run: api.changes.diff,
  },
  files__tree: {
    description: "List files and modified paths in the repositories attached to this thread.",
    run: api.files.tree,
  },
  files__read: {
    description: "Read a file by relative path in a repository attached to this thread. Use files__tree to find its repoPath.",
    run: api.files.read,
  },
  repos__summary: {
    description: "Check the branch and setup state of each worktree for this thread.",
    run: api.repos.summary,
  },
  worktrees__nameBranch: {
    description: "Name the Git branch of the thread this turn runs in, in every one of its repositories. " +
      "Call it once, before the first push. A pushed branch keeps its name.",
    run: api.worktrees.nameBranch,
  },
});
