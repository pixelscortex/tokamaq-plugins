import * as path from "node:path";
import { action, v, type CallerActionContext, type Id } from "@tokamaq/sdk";
import { api as chat } from "plugin:chat/server";
import { internal } from "./_generated/internal";
import { currentBranch } from "../local/changes";
import { repository } from "../local/git";

export type AttachedRepo = {
  readonly name: string;
  readonly path: string;
  readonly primary: boolean;
  readonly branch: string | null;
  readonly isGit: boolean;
};

function repoDisplayName(folder: string): string {
  const cleaned = folder.replace(/[\\/]+$/, "");
  const base = path.basename(cleaned);
  return base || cleaned;
}

export async function resolveThreadRepos(
  ctx: CallerActionContext,
  threadId: Id<"threads">,
): Promise<AttachedRepo[]> {
  const [primaryFolder, extras] = await Promise.all([
    ctx.runQuery(chat.deviceFolder, { threadId }),
    ctx.runQuery(internal["repo-data"].ownList, { threadId }),
  ]);

  const seen = new Set<string>();
  const raw: { path: string; name: string; primary: boolean }[] = [];
  if (primaryFolder) {
    const cleaned = primaryFolder.replace(/[\\/]+$/, "");
    seen.add(cleaned);
    raw.push({ path: cleaned, name: repoDisplayName(cleaned), primary: true });
  }
  for (const extra of extras) {
    const cleaned = extra.path.replace(/[\\/]+$/, "");
    if (!cleaned || seen.has(cleaned)) continue;
    seen.add(cleaned);
    raw.push({ path: cleaned, name: extra.name || repoDisplayName(cleaned), primary: false });
  }

  return Promise.all(
    raw.map(async (item) => {
      const repo = await repository(ctx, item.path).catch(() => null);
      if (!repo) return { ...item, branch: null, isGit: false };
      const branch = await currentBranch(ctx, repo).catch(() => null);
      return { ...item, branch, isGit: true };
    }),
  );
}

export const allForThread = action({
  on: "caller",
  args: { threadId: v.id("threads") },
  handler: (ctx, { threadId }) => resolveThreadRepos(ctx, threadId),
});
