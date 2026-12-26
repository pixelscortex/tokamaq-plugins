/// <reference types="node" />
import { createHash } from "node:crypto";
import { lstat, mkdir, readdir, readFile, realpath, rename, rmdir, unlink } from "node:fs/promises";
import { basename, dirname, relative, sep } from "node:path";
import type { CallerActionContext } from "@tokamaq/sdk";
import { baseRefName, onOrigin, parseBase } from "../shared/base-branch";
import { deleteBranchAt, fetchOrigin, folderPath, inspectHead, inspectRepository, readGit, readGitUntil, renameBranch, repository, writeWorktree } from "./git";
import { ancestors, isFullLocalPath, join, pathKey, resolveGitPath, samePath } from "./paths";

type Registration = { path: string; gitDir: string };
export type WorktreeLocation = Registration & { reservedPath: string; recovery?: Registration | null };

type Identity = { gitCommonDir: string; gitDir: string };
export type Worktree = Identity & { repoRoot: string; path: string; reservedPath: string; branch: string; baseCommit: string; prefix: string; setupFolders?: string[] };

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
  const repo = await inspectRepository(ctx, folder);
  if (!repo) return null;
  const sourceRoot = await realpath(repo.root);
  const head = await inspectHead(ctx, sourceRoot);
  if (!head) return null;
  const [gitCommonDir, baseRef, dirty, entries] = await Promise.all([
    commonDir(ctx, sourceRoot),
    branchName(ctx, sourceRoot),
    dirtyFiles(ctx, sourceRoot),
    readGit(ctx, sourceRoot, ["worktree", "list", "--porcelain", "-z"]),
  ]);
  const main = entries.join("\n").split("\0", 1)[0];
  if (!main?.startsWith("worktree ")) throw new Error("Git could not identify the main repository.");
  const repoRoot = await realpath(main.slice("worktree ".length));
  return { repoRoot, gitCommonDir, head, baseRef: baseRef ?? "HEAD", dirty, prefix: repo.prefix };
}

/** The branch new work starts from when nobody chose one: what the remote calls its default, else main or master. */
export async function defaultBranch(ctx: CallerActionContext, repoRoot: string) {
  const heads = new Set(await readGit(ctx, repoRoot, ["for-each-ref", "--format=%(refname:lstrip=2)", "refs/heads"]));
  const [remote] = await readGit(ctx, repoRoot, ["symbolic-ref", "-q", "refs/remotes/origin/HEAD"]).catch(() => []);
  return [remote?.replace("refs/remotes/origin/", ""), "main", "master"].find((name) => name && heads.has(name));
}

/** Whether this is the copy Tokamaq made of a remote, which nobody works in. */
export async function isManaged(ctx: CallerActionContext, repoRoot: string) {
  const [mark] = await readGit(ctx, repoRoot, ["config", "--local", "--get", "tokamaq.managed"]).catch(() => []);
  return mark === "true";
}

/** The base nobody has to choose. A copy's own branches only get older, so it starts from origin. */
export async function startingBranch(ctx: CallerActionContext, repoRoot: string) {
  const [branch, managed] = await Promise.all([defaultBranch(ctx, repoRoot), isManaged(ctx, repoRoot)]);
  return branch && managed ? onOrigin(branch) : branch;
}

export async function originUrl(ctx: CallerActionContext, repoRoot: string) {
  const [url] = await readGit(ctx, repoRoot, ["config", "--local", "--get", "remote.origin.url"]).catch(() => []);
  return url;
}

/** What new work can start from: the default branch first, then the most recently used. Each is followed by its copy on origin. */
export async function baseBranches(ctx: CallerActionContext, repoRoot: string) {
  const list = (refs: string, strip: number) =>
    readGit(ctx, repoRoot, ["for-each-ref", `--format=%(refname:lstrip=${strip})`, "--sort=-committerdate", "--count=200", refs]);
  const [heads, remote, first, managed] = await Promise.all([
    list("refs/heads", 2), list("refs/remotes/origin", 3), defaultBranch(ctx, repoRoot), isManaged(ctx, repoRoot),
  ]);
  const local = managed ? heads.filter((name) => name !== first) : heads;
  const shared = new Set(remote.filter((name) => name !== "HEAD"));
  return [...new Set([...(first ? [first] : []), ...local, ...shared])]
    .flatMap((name) => [...(local.includes(name) ? [name] : []), ...(shared.has(name) ? [onOrigin(name)] : [])]);
}

type Renamed = { repoRoot: string; path: string; branch: string };

/** Why this branch cannot be used in this repository; nothing when it can. */
export async function branchProblem(ctx: CallerActionContext, worktree: Renamed, name: string): Promise<string | undefined> {
  if (!/^[A-Za-z0-9][A-Za-z0-9._/-]{1,79}$/.test(name) ||
      !await readGit(ctx, worktree.repoRoot, ["check-ref-format", `refs/heads/${name}`]).then(() => true, () => false))
    return "Use 2 to 80 letters, numbers, dashes, dots or slashes, for example fix/safe-reload.";
  const refs = await readGit(ctx, worktree.repoRoot, ["for-each-ref", "--format=%(refname)", "refs/heads", "refs/remotes"]);
  const wanted = name.toLowerCase();
  // Two branches cannot be a file and a folder of the same path, and macOS ignores case.
  if (refs.some((ref) => {
    const other = ref.replace(/^refs\/(?:heads|remotes\/[^/]+)\//, "").toLowerCase();
    if (ref === `refs/heads/${worktree.branch}`) return false;
    return other === wanted || (ref.startsWith("refs/heads/") && (other.startsWith(wanted + "/") || wanted.startsWith(other + "/")));
  })) return `The branch ${name} already exists. Pick another name.`;
  // tokamaq/x cannot become tokamaq/x/y while the old name still exists.
  if (wanted.startsWith(worktree.branch.toLowerCase() + "/")) return "Pick a name that does not start with the current branch.";
}

/** A pushed branch keeps its name: a pull request may depend on it. */
export async function branchPushed(ctx: CallerActionContext, { repoRoot, branch }: Renamed) {
  const refs = await readGit(ctx, repoRoot, ["for-each-ref", "--format=%(refname)", "refs/remotes"]);
  return refs.some((ref) => ref.replace(/^refs\/remotes\/[^/]+\//, "") === branch);
}

/** Renames the branch in every repository, or in none of them. */
export async function renameBranches(ctx: CallerActionContext, worktrees: readonly Renamed[], name: string) {
  const done: Renamed[] = [];
  try {
    for (const worktree of worktrees) {
      await renameBranch(ctx, worktree.repoRoot, worktree.branch, name);
      done.push(worktree);
    }
  } catch (cause) {
    for (const worktree of done) await renameBranch(ctx, worktree.repoRoot, name, worktree.branch).catch(() => {});
    throw cause;
  }
}

export function repositoryDigest(repoRoot: string) {
  return createHash("sha256").update(repoRoot).digest("hex").slice(0, 8);
}

export async function baseCommit(ctx: CallerActionContext, repoRoot: string, ref: string, detached = false) {
  const { branch, origin } = parseBase(ref);
  const missing = () => new Error(origin ? `No branch named “${branch}” on origin.` : `No local branch named “${ref}”.`);
  const full = detached ? "HEAD" : baseRefName(ref);
  if (!detached) await readGit(ctx, repoRoot, ["check-ref-format", full]).catch(() => { throw missing(); });
  // Never fall back to an older copy: whoever picked origin asked for its latest commit.
  if (!detached && origin) await fetchOrigin(ctx, repoRoot, branch).catch((cause: Error) => {
    throw new Error(`Couldn’t get the latest ${branch} from origin: ${cause.message} To use the copy on this computer, start from ${branch}.`);
  });
  const [commit] = await readGit(ctx, repoRoot, ["rev-parse", "--verify", "--end-of-options", `${full}^{commit}`]).catch(() => []);
  if (!commit) throw missing();
  return commit;
}

export async function branchTaken(ctx: CallerActionContext, { repoRoot, branch }: Worktree) {
  const desc = `refs/heads/${branch}`;
  const refs = await readGit(ctx, repoRoot, ["for-each-ref", "--format=%(refname)", "refs/heads/tokamaq"]);
  return refs.some((ref) => ref === desc || ref.startsWith(desc + "/") || desc.startsWith(ref + "/"));
}

async function dirtyFiles(ctx: CallerActionContext, path: string) {
  return (await readGit(ctx, path, ["status", "--porcelain", "--untracked-files=all"])).length;
}

/** Ignored folders, as Git lists them. A name Git has to quote is left out, so it is never removed for the person. */
export async function ignoredFolders(ctx: CallerActionContext, path: string) {
  const lines = await readGit(ctx, path, ["status", "--porcelain", "--ignored", "--untracked-files=normal"]);
  return lines.flatMap((line) => /^!! ([^"].*\/)$/.exec(line)?.[1] ?? []);
}

// Installed packages and build output. Git ignores them, and the tool that made them makes them again.
const REBUILT = /^!! (?:.*\/)?(?:node_modules\/?|(?:target|dist|build|\.next|\.nuxt|\.turbo|\.vite|coverage|\.venv|__pycache__|\.pytest_cache)\/|\.DS_Store)$/;

/** Whether removing the worktree would lose a file that nothing can make again. */
export async function holdsFiles(ctx: CallerActionContext, { path, setupFolders = [] }: Pick<Worktree, "path" | "setupFolders">) {
  if (await dirtyFiles(ctx, path)) return true;
  const ignored = await readGit(ctx, path, ["status", "--porcelain", "--ignored", "--untracked-files=normal"]);
  return ignored.some((line) => !REBUILT.test(line) && !setupFolders.some((folder) => line.startsWith(`!! ${folder}`)));
}

/** Whether a cleanup command may run here: nothing uncommitted, and no Git operation under way. */
export async function isSettled(ctx: CallerActionContext, worktree: Worktree) {
  return await matchesWorktree(ctx, worktree.path, worktree).catch(() => false) &&
    !await dirtyFiles(ctx, worktree.path) && !await operationInProgress(ctx, worktree.path);
}

export async function existingPath(path: string) {
  return lstat(path).then(() => true, (cause: NodeJS.ErrnoException) => {
    if (cause.code === "ENOENT") return false;
    throw cause;
  });
}

async function registeredFolder({ gitDir }: Identity) {
  const file = (await readFile(join(gitDir, "gitdir"), "utf8")).replace(/\r?\n$/, "");
  const root = dirname(resolveGitPath(gitDir, file));
  return realpath(root).catch(() => root);
}

async function registeredAt(identity: Identity, path: string) {
  return samePath(await registeredFolder(identity), await realpath(path).catch(() => path));
}

async function linkedIdentity(ctx: CallerActionContext, path: string, identity: Identity) {
  if (!isFullLocalPath(path) || !await existingPath(path)) return false;
  const repo = await repository(ctx, path);
  if (!repo || repo.prefix) return false;
  const [common, gitDir] = await Promise.all([
    commonDir(ctx, repo.root),
    readGit(ctx, repo.root, ["rev-parse", "--absolute-git-dir"]).then((lines) => realpath(lines.join("\n"))),
  ]);
  return !samePath(gitDir, common) && samePath(common, identity.gitCommonDir) && samePath(gitDir, identity.gitDir);
}

export async function matchesWorktree(ctx: CallerActionContext, path: string, identity: Identity) {
  return await linkedIdentity(ctx, path, identity) && await registeredAt(identity, await realpath(path));
}

export async function existingAncestor(path: string, exists = existingPath) {
  if (await exists(path)) return path;
  for (const ancestor of ancestors(path)) {
    if (await exists(ancestor)) return ancestor;
  }
  throw new Error("The worktree path’s filesystem root is unavailable.");
}

async function canonicalPath(path: string) {
  for (const ancestor of [path, ...ancestors(path)]) {
    try {
      return join(await realpath(ancestor), relative(ancestor, path));
    } catch (cause) {
      if ((cause as NodeJS.ErrnoException).code !== "ENOENT") throw cause;
    }
  }
  throw new Error("The worktree path’s filesystem root is unavailable.");
}

function inside(path: string, root: string) {
  const key = pathKey(root);
  return pathKey(path) === key || pathKey(path).startsWith(key.endsWith(sep) ? key : key + sep);
}

export async function checkWorktreeLocation(path: string, repoRoot: string, others: WorktreeLocation[]) {
  const found = await canonicalPath(path);
  if (inside(found, repoRoot) || inside(found, await canonicalPath(repoRoot)))
    throw new Error("A thread’s worktree cannot be inside the original Git repository.");
  const nested = "A thread’s worktree cannot be inside or contain another thread’s worktree.";
  const gitDirs = new Set<string>();
  for (const other of others) {
    gitDirs.add(pathKey(other.gitDir));
    if (other.recovery) gitDirs.add(pathKey(other.recovery.gitDir));
    for (const location of [other.path, other.reservedPath, other.recovery?.path]) {
      if (!location) continue;
      const canonical = await canonicalPath(location);
      if ([location, canonical].some((root) => inside(found, root) || inside(root, found)))
        throw new Error(nested);
    }
  }
  if (!gitDirs.size) return;
  for (const root of [found, ...ancestors(found)]) {
    const link = join(root, ".git");
    const stat = await lstat(link).catch(() => undefined);
    if (!stat?.isFile() || stat.size > 128 * 1024) continue;
    const target = /^gitdir: (.+)\r?\n?$/.exec(await readFile(link, "utf8"))?.[1];
    if (!target) continue;
    const gitDir = await realpath(resolveGitPath(root, target)).catch(() => undefined);
    if (gitDir && gitDirs.has(pathKey(gitDir))) throw new Error(nested);
  }
}

async function prepareParent(worktree: Worktree) {
  const parent = dirname(worktree.path);
  await checkWorktreeLocation(worktree.path, worktree.repoRoot, []);
  await mkdir(parent, { recursive: true });
}

export async function ensureThreadFolder({ path, prefix }: Worktree) {
  if (!prefix) return;
  const folder = join(path, prefix);
  const ancestor = await existingAncestor(folder);
  if (!samePath(await realpath(ancestor), join(await realpath(path), relative(path, ancestor))))
    throw new Error("The chosen subfolder points outside the worktree location.");
  await mkdir(folder, { recursive: true });
}

export async function checkRepository(ctx: CallerActionContext, worktree: Worktree) {
  if (!isFullLocalPath(worktree.repoRoot) ||
      !samePath(await commonDir(ctx, worktree.repoRoot).catch(() => ""), worktree.gitCommonDir))
    throw new Error("The original Git repository is no longer available.");
}

export async function addWorktree(ctx: CallerActionContext, worktree: Worktree) {
  if (await existingPath(worktree.path)) {
    if (await matchesWorktree(ctx, worktree.path, worktree) && await branchName(ctx, worktree.path) === worktree.branch) return;
    throw new Error("The worktree path already exists and does not match this thread.");
  }
  await checkRepository(ctx, worktree);
  await prepareParent(worktree);
  // Git names its registration after the folder. A project's folders carry the repository's
  // name instead of the reserved key, so those are made under the key and then moved.
  const staged = join(dirname(worktree.path), basename(worktree.gitDir));
  if (!samePath(staged, worktree.path) && await matchesWorktree(ctx, staged, worktree).catch(() => false)) {
    if (await branchName(ctx, staged) !== worktree.branch) throw new Error("The staged worktree does not match this thread.");
  } else {
    if (await existingPath(worktree.gitDir)) throw new Error("The worktree’s Git registration is already occupied.");
    await writeWorktree(ctx, worktree.repoRoot, "add", "-b", worktree.branch, staged, worktree.baseCommit);
  }
  if (!samePath(staged, worktree.path)) await writeWorktree(ctx, worktree.repoRoot, "move", "--", staged, worktree.path);
  if (!await matchesWorktree(ctx, worktree.path, worktree))
    throw new Error("Git created a worktree with an unexpected registration. Locate it manually.");
}

async function removeRecoveryBackup(dir: string) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) await removeRecoveryBackup(path);
    else await unlink(path);
  }
  await rmdir(dir);
}

export async function restoreWorktree(ctx: CallerActionContext, worktree: Worktree, recovery: { gitDir: string; path: string }) {
  const restored = { ...worktree, gitDir: recovery.gitDir };
  const backup = join(worktree.gitCommonDir, `tokamaq-worktree-recovery-${basename(recovery.gitDir)}`);
  async function finish() {
    if (await existingPath(backup) && (await lstat(backup)).isDirectory() &&
        await registeredAt({ ...worktree, gitDir: backup }, worktree.path).catch(() => false))
      await removeRecoveryBackup(backup);
  }
  if (await matchesWorktree(ctx, restored.path, restored).catch(() => false)) {
    await finish();
    return;
  }
  if (await existingPath(worktree.path)) throw new Error("The worktree path is occupied. Locate the worktree or move the occupying folder first.");
  await checkRepository(ctx, worktree);
  await prepareParent(worktree);
  const staged = { ...restored, path: recovery.path };
  if (!await matchesWorktree(ctx, staged.path, staged)) {
    if (await existingPath(staged.path) || await existingPath(staged.gitDir))
      throw new Error("The worktree recovery location is occupied.");
    const registered = await existingPath(worktree.gitDir);
    if (registered) {
      if (!samePath(await realpath(worktree.gitDir), worktree.gitDir) ||
          !await registeredAt(worktree, worktree.path) || await existingPath(join(worktree.gitDir, "locked")) ||
          await existingPath(backup))
        throw new Error("The worktree’s Git registration is locked or points elsewhere. Locate the worktree first.");
      // Park only this registration. A moved folder must never share the new Git index.
      await rename(worktree.gitDir, backup);
    } else if (!samePath(worktree.path, worktree.reservedPath) && !await registeredAt({ ...worktree, gitDir: backup }, worktree.path).catch(() => false)) {
      throw new Error("The relocated worktree’s Git registration is missing. Locate it first.");
    }
    try {
      await prepareParent(staged);
      await writeWorktree(ctx, worktree.repoRoot, "add", "--", staged.path, staged.branch);
    } catch (cause) {
      if (!await existingPath(staged.gitDir) && await existingPath(backup))
        await rename(backup, worktree.gitDir);
      throw cause;
    }
  }
  if (!await matchesWorktree(ctx, staged.path, staged) || await branchName(ctx, staged.path) !== worktree.branch)
    throw new Error("The staged worktree does not match this thread.");
  try {
    await writeWorktree(ctx, worktree.repoRoot, "move", "--", staged.path, restored.path);
  } catch (cause) {
    throw new Error(`The restored worktree is at ${staged.path}. Remove the obstruction and retry Restore.`, { cause });
  }
  if (!await matchesWorktree(ctx, restored.path, restored))
    throw new Error("Git restored the worktree with an unexpected registration.");
  await finish();
}

export async function locateWorktree(ctx: CallerActionContext, worktree: Worktree, path: string) {
  const expanded = folderPath(path.trim());
  if (!await linkedIdentity(ctx, expanded, worktree) || await branchName(ctx, expanded) !== worktree.branch)
    throw new Error("Choose this thread’s linked worktree root on its original branch and in its original Git repository.");
  const found = await realpath(expanded);
  if (!await registeredAt(worktree, found) && await existingPath(await registeredFolder(worktree)))
    throw new Error("The Git registration points to a different worktree folder.");
  return found;
}

export async function repairWorktree(ctx: CallerActionContext, worktree: Worktree, found: string) {
  if (await registeredAt(worktree, found)) return;
  await checkRepository(ctx, worktree);
  await writeWorktree(ctx, worktree.repoRoot, "repair", found);
}

async function operationInProgress(ctx: CallerActionContext, path: string) {
  const markers = ["MERGE_HEAD", "rebase-merge", "rebase-apply", "CHERRY_PICK_HEAD", "REVERT_HEAD", "sequencer", "BISECT_START"];
  const args = markers.flatMap((marker) => ["--git-path", marker]);
  const paths = await readGit(ctx, path, ["rev-parse", "--path-format=absolute", ...args]);
  if (paths.length !== markers.length) throw new Error("Git could not check for an operation in progress.");
  for (const marker of paths) {
    if (await existingPath(marker)) return true;
  }
  return false;
}

/** Whether removing this worktree is allowed and loses nothing. */
export function canRemoveWorktree(ctx: CallerActionContext, worktree: Worktree, others: WorktreeLocation[]): Promise<boolean> {
  return (async () => {
    await checkWorktreeLocation(worktree.path, worktree.repoRoot, others);
    return await matchesWorktree(ctx, worktree.path, worktree) &&
      !await holdsFiles(ctx, worktree) &&
      await readGitUntil(ctx, worktree.path, ["ls-files", "-v"], (line) => !/^[a-zS] /.test(line)) &&
      !await operationInProgress(ctx, worktree.path);
  })().catch(() => false);
}

export async function removeWorktree(ctx: CallerActionContext, worktree: Worktree, others: WorktreeLocation[], mode: "delete" | "settle" = "delete"): Promise<boolean> {
  if (!await canRemoveWorktree(ctx, worktree, others)) return false;
  const branch = await branchName(ctx, worktree.path);
  if (mode === "settle" && (branch !== worktree.branch || worktree.path !== worktree.reservedPath)) return false;
  if (!branch) {
    const refs = await readGit(ctx, worktree.path, ["for-each-ref", "--contains", "HEAD", "refs/heads", "refs/tags"]);
    if (!refs.length) return false;
  }
  await checkRepository(ctx, worktree);
  const tip = await baseCommit(ctx, worktree.repoRoot, worktree.branch).catch(() => undefined);
  const ahead = tip && (await readGit(ctx, worktree.repoRoot, ["rev-list", "--count", `${worktree.baseCommit}..${tip}`]).catch(() => []))[0];
  try {
    await checkWorktreeLocation(worktree.path, worktree.repoRoot, others);
    await writeWorktree(ctx, worktree.repoRoot, "remove", "--", worktree.path);
  } catch {
    return false;
  }
  if (mode === "delete" && tip && ahead === "0") {
    const refs = await readGit(ctx, worktree.repoRoot, ["worktree", "list", "--porcelain"]).catch(() => undefined);
    if (refs && !refs.includes(`branch refs/heads/${worktree.branch}`))
      await deleteBranchAt(ctx, worktree.repoRoot, worktree.branch, tip).catch(() => {});
  }
  return true;
}
