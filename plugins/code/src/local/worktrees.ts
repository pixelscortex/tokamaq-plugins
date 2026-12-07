/// <reference types="node" />
import { createHash } from "node:crypto";
import { lstat, mkdir, realpath } from "node:fs/promises";
import { basename, dirname, relative, sep } from "node:path";
import type { CallerActionContext } from "@tokamaq/sdk";
import { deleteBranchAt, readGit, repository, writeWorktree } from "./git";
import { isFullLocalPath, join, pathKey, samePath } from "./paths";

type Identity = { gitCommonDir: string; branch: string };
export type Worktree = Identity & { repoRoot: string; path: string; baseCommit: string };

export const MISSING_WORKTREE = "This thread’s worktree is missing or has moved. Restore or locate it in the thread header.";

async function commonDir(ctx: CallerActionContext, root: string) {
  const path = await readGit(ctx, root, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
  return realpath(path.join("\n"));
}

async function branchName(ctx: CallerActionContext, root: string) {
  const [ref] = await readGit(ctx, root, ["symbolic-ref", "-q", "HEAD"]).catch(() => []);
  return ref?.slice("refs/heads/".length);
}

export async function inspectFolder(ctx: CallerActionContext, folder: string) {
  const repo = await repository(ctx, folder);
  if (!repo) return null;
  const repoRoot = await realpath(repo.root);
  const [head] = await readGit(ctx, repoRoot, ["rev-parse", "--verify", "HEAD^{commit}"]).catch(() => []);
  if (!head) return null;
  const [gitCommonDir, baseRef, dirty] = await Promise.all([
    commonDir(ctx, repoRoot),
    branchName(ctx, repoRoot),
    dirtyFiles(ctx, repoRoot),
  ]);
  return { repoRoot, gitCommonDir, baseRef: baseRef ?? "HEAD", dirty };
}

export async function baseCommit(ctx: CallerActionContext, repoRoot: string, ref: string, detached = false) {
  const full = detached ? "HEAD" : `refs/heads/${ref}`;
  if (!detached) await readGit(ctx, repoRoot, ["check-ref-format", full]).catch(() => {
    throw new Error(`No local branch named “${ref}”.`);
  });
  const [commit] = await readGit(ctx, repoRoot, ["rev-parse", "--verify", "--end-of-options", `${full}^{commit}`]).catch(() => []);
  if (!commit) throw new Error(`No local branch named “${ref}”.`);
  return commit;
}

export function worktreeTarget(data: string, repoRoot: string, text: string, key: string) {
  const digest = createHash("sha256").update(repoRoot).digest("hex").slice(0, 8);
  const slug = text.trim().split("\n", 1)[0]!.toLowerCase().replace(/[^a-z0-9]+/g, "-")
    .slice(0, 32).replace(/^-|-$/g, "");
  return {
    path: join(data, "worktrees", `${basename(repoRoot)}-${digest}`, key),
    branch: `tokamaq/${slug || "thread"}-${key.slice(0, 4)}`,
  };
}

async function dirtyFiles(ctx: CallerActionContext, path: string) {
  return (await readGit(ctx, path, ["status", "--porcelain", "--untracked-files=all"])).length;
}

export async function existingPath(path: string) {
  return lstat(path).then(() => true, (cause: NodeJS.ErrnoException) => {
    if (cause.code === "ENOENT") return false;
    throw cause;
  });
}

/** Accept only the root of a worktree on the recorded branch in the recorded repository. */
export async function matchesWorktree(ctx: CallerActionContext, path: string, identity: Identity) {
  if (!await existingPath(path)) return false;
  const repo = await repository(ctx, path).catch(() => undefined);
  if (!repo || repo.prefix) return false;
  return await branchName(ctx, repo.root) === identity.branch &&
    samePath(await commonDir(ctx, repo.root), identity.gitCommonDir);
}

async function prepareParent(worktree: Worktree) {
  const parent = dirname(worktree.path);
  let ancestor = parent;
  while (!await existingPath(ancestor)) ancestor = dirname(ancestor);
  const canonical = join(await realpath(ancestor), relative(ancestor, parent));
  const repo = pathKey(worktree.repoRoot);
  if (pathKey(canonical) === repo || pathKey(canonical).startsWith(repo.endsWith(sep) ? repo : repo + sep))
    throw new Error("The app data folder must be outside the Git repository.");
  await mkdir(parent, { recursive: true });
}

async function checkRepository(ctx: CallerActionContext, worktree: Worktree) {
  if (!isFullLocalPath(worktree.repoRoot) ||
      !samePath(await commonDir(ctx, worktree.repoRoot), worktree.gitCommonDir))
    throw new Error("The original Git repository is no longer available.");
}

export async function addWorktree(ctx: CallerActionContext, worktree: Worktree) {
  if (await existingPath(worktree.path)) {
    if (await matchesWorktree(ctx, worktree.path, worktree)) return;
    throw new Error("The worktree path already exists and does not match this thread.");
  }
  await checkRepository(ctx, worktree);
  await prepareParent(worktree);
  await writeWorktree(ctx, worktree.repoRoot, "add", "-b", worktree.branch, worktree.path, worktree.baseCommit);
}

export async function restoreWorktree(ctx: CallerActionContext, worktree: Worktree) {
  if (await matchesWorktree(ctx, worktree.path, worktree)) return;
  if (await existingPath(worktree.path)) throw new Error("The worktree path is occupied. Locate the worktree or move the occupying folder first.");
  await checkRepository(ctx, worktree);
  await prepareParent(worktree);
  await writeWorktree(ctx, worktree.repoRoot, "prune", "--expire", "now");
  await writeWorktree(ctx, worktree.repoRoot, "add", "--", worktree.path, worktree.branch);
}

export async function locateWorktree(ctx: CallerActionContext, worktree: Worktree, path: string) {
  if (!isFullLocalPath(path) || !await matchesWorktree(ctx, path, worktree))
    throw new Error("Choose the worktree root on this thread’s branch and in its original Git repository.");
  const found = await realpath(path);
  if (!samePath(found, worktree.path)) {
    await checkRepository(ctx, worktree);
    await writeWorktree(ctx, worktree.repoRoot, "repair", found);
  }
  return found;
}

export async function removeWorktree(ctx: CallerActionContext, worktree: Worktree): Promise<boolean> {
  if (!await matchesWorktree(ctx, worktree.path, worktree) || await dirtyFiles(ctx, worktree.path)) return false;
  await checkRepository(ctx, worktree);
  const tip = await baseCommit(ctx, worktree.repoRoot, worktree.branch);
  const [ahead] = await readGit(ctx, worktree.repoRoot, ["rev-list", "--count", `${worktree.baseCommit}..${tip}`]);
  await writeWorktree(ctx, worktree.repoRoot, "remove", "--", worktree.path);
  if (ahead === "0") {
    const refs = await readGit(ctx, worktree.repoRoot, ["worktree", "list", "--porcelain"]);
    if (!refs.includes(`branch refs/heads/${worktree.branch}`))
      await deleteBranchAt(ctx, worktree.repoRoot, worktree.branch, tip);
  }
  return true;
}
