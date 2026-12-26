/// <reference types="node" />
import { cp, lstat, mkdtemp, realpath, rm, unlink } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { dirname, sep } from "node:path";
import { ancestors, gitRelativePath, isFullLocalPath, join, nativePath, readWorktree, resolveGitPath } from "./paths";
import type { CallerActionContext, Id } from "@tokamaq/sdk";

export type Repository = { root: string; prefix: string };
type TurnSnapshot = { root: string; threadId: Id<"threads">; turnId: string };
const repositoryEnv =
  /^GIT_(?:DIR|WORK_TREE|INDEX_FILE|OBJECT_DIRECTORY|ALTERNATE_OBJECT_DIRECTORIES|COMMON_DIR|NAMESPACE|PREFIX|CONFIG.*)$/i;

export function threadRefs(threadId: string): string {
  return `refs/tokamaq/threads/${key(threadId)}`;
}

export function turnRefs(threadId: string, turnId: string): string {
  return `${threadRefs(threadId)}/turns/${key(turnId)}`;
}

// Tokamaq ids contain a table and a colon, neither of which Git needs.
function key(id: string): string {
  const key = id.slice(id.lastIndexOf(":") + 1);
  if (!/^[A-Za-z0-9_-]+$/.test(key)) throw new Error("Invalid snapshot id");
  return key;
}

async function lines(stream: AsyncIterable<string>): Promise<string[]> {
  const out: string[] = [];
  for await (const line of stream) out.push(line);
  return out;
}

function startGit(
  ctx: CallerActionContext,
  cwd: string,
  args: string[],
  override: Record<string, string> = {},
  finishOnCancel = false,
) {
  // A surrounding Git session must not redirect us to another repository or index.
  const env = Object.fromEntries(
    Object.entries(process.env).filter(
      (entry): entry is [string, string] => !repositoryEnv.test(entry[0]) && entry[1] !== undefined,
    ),
  );
  return ctx.proc(
    [
      "git",
      "-c",
      "core.fsmonitor=false",
      "-c",
      "core.hooksPath=/dev/null",
      "-c",
      "core.splitIndex=false",
      "-c",
      "core.quotePath=true",
      // User config may permit an indefinite wait for another Git writer.
      ...(finishOnCancel ? ["-c", "core.filesRefLockTimeout=100", "-c", "core.packedRefsTimeout=1000"] : []),
      ...args,
    ],
    { cwd, env: { ...env, LC_ALL: "C", GIT_OPTIONAL_LOCKS: "0", ...override }, finishOnCancel },
  );
}

function gitAt(
  ctx: CallerActionContext,
  cwd: string,
  override: Record<string, string> = {},
  signal = ctx.signal,
) {
  return async (args: string[], input?: string) => {
    if (signal.aborted) throw new Error("Snapshot cancelled");
    // An interrupted ref transaction can leave a lock in the user's repository.
    const writesRefs = args[0] === "update-ref" || args[0] === "worktree" || args[0] === "branch";
    const program = startGit(ctx, cwd, args, override, writesRefs);
    const stop = () => program.stop("SIGKILL");
    if (!writesRefs) signal.addEventListener("abort", stop, { once: true });
    try {
      if (input !== undefined) program.write(input);
      program.closeInput();
      const [out, err, code] = await Promise.all([
        lines(program.stdout),
        lines(program.stderr),
        program.exited,
      ]);
      return { out, err, code };
    } finally {
      signal.removeEventListener("abort", stop);
    }
  };
}

/** Runs a read-only Git command in `root` and resolves its output lines; fails on a non-zero exit. */
export async function readGit(ctx: CallerActionContext, root: string, args: string[]): Promise<string[]> {
  return checked(gitAt(ctx, root), args);
}

const FETCH_MS = 60_000;

const CLONE_MS = 15 * 60_000;

class TimedOut extends Error {}

/** Talks to a Git server. It never asks for a password, and gives up on a dead connection. */
async function overNetwork(ctx: CallerActionContext, cwd: string, args: string[], limit: number): Promise<void> {
  const program = startGit(ctx, cwd, args, { GIT_TERMINAL_PROMPT: "0" });
  let late = false;
  const stop = () => program.stop("SIGTERM");
  const timer = setTimeout(() => { late = true; stop(); }, limit);
  ctx.signal.addEventListener("abort", stop, { once: true });
  try {
    program.closeInput();
    const [, err, code] = await Promise.all([lines(program.stdout), lines(program.stderr), program.exited]);
    if (late) throw new TimedOut(`The Git server took longer than ${limit === FETCH_MS ? "a minute" : `${limit / 60_000} minutes`}.`);
    if (code !== 0) {
      // A server's own answer ("ERROR: Repository not found.") says more than Git's general one.
      const line = err.find((text) => text.startsWith("ERROR:")) ?? err.find((text) => text.startsWith("fatal:")) ?? err.at(-1);
      throw new Error(line?.replace(/^(?:ERROR|fatal):\s*/, "").trim().replace(/([^.!?])$/, "$1.") ?? `Git stopped with ${code}.`);
    }
  } finally {
    clearTimeout(timer);
    ctx.signal.removeEventListener("abort", stop);
  }
}

/** Updates one branch of `origin`. */
export function fetchOrigin(ctx: CallerActionContext, root: string, branch: string): Promise<void> {
  return overNetwork(ctx, root,
    ["fetch", "--quiet", "--no-tags", "--end-of-options", "origin", `+refs/heads/${branch}:refs/remotes/origin/${branch}`], FETCH_MS);
}

/** Clones the first address that answers, marked as Tokamaq's own copy. Fails with the first address's reason. */
export async function cloneRepository(ctx: CallerActionContext, urls: readonly string[], path: string): Promise<void> {
  let first: unknown;
  for (const url of urls) {
    try {
      return await overNetwork(ctx, dirname(path), ["clone", "--quiet", "-c", "tokamaq.managed=true", "--", url, path], CLONE_MS);
    } catch (cause) {
      first ??= cause;
      if (cause instanceof TimedOut || ctx.signal.aborted) break;
    }
  }
  throw first;
}

/** Completes a worktree operation even if the caller disconnects during it. */
export async function writeWorktree(
  ctx: CallerActionContext, root: string, operation: "add" | "remove" | "move" | "repair", ...args: string[]
): Promise<void> {
  const result = await gitAt(ctx, root)(["worktree", operation, ...args]);
  if (result.code !== 0) throw new Error(`Git could not ${operation} the worktree: ${result.err.join("\n")}`);
}

/** Renames a branch, and the HEAD of the worktree that has it checked out. Git refuses a taken name. */
export async function renameBranch(ctx: CallerActionContext, root: string, from: string, to: string) {
  await checked(gitAt(ctx, root), ["branch", "-m", from, to]);
}

/** Delete only the exact tip inspected by the caller. */
export async function deleteBranchAt(ctx: CallerActionContext, root: string, branch: string, tip: string) {
  await checked(gitAt(ctx, root), ["update-ref", "--no-deref", "-d", `refs/heads/${branch}`, tip]);
}

/**
 * Hands each output line of a read-only Git command in `root` to `take` until
 * it returns false, then stops Git: a huge diff is never read whole. Resolves
 * false when Git was stopped early.
 */
export async function readGitUntil(
  ctx: CallerActionContext,
  root: string,
  args: string[],
  take: (line: string) => boolean,
): Promise<boolean> {
  const program = startGit(ctx, root, args);
  program.closeInput();
  const errors = lines(program.stderr);
  let complete = true;
  for await (const line of program.stdout) {
    if (!take(line)) {
      complete = false;
      program.stop("SIGKILL");
      break;
    }
  }
  const code = await program.exited;
  const err = await errors;
  if (complete && code !== 0) throw new Error(`Git could not ${args[0]}: ${err.join("\n")}`);
  return complete;
}

type Git = ReturnType<typeof gitAt>;

function isMissing(cause: unknown): boolean {
  return cause instanceof Error && "code" in cause && cause.code === "ENOENT";
}

async function checked(git: Git, args: string[], stdin?: string): Promise<string[]> {
  const result = await git(args, stdin);
  if (result.code !== 0) throw new Error(`Git could not ${args[0]}: ${result.err.join("\n")}`);
  return result.out;
}

async function lookupRepository(
  ctx: CallerActionContext, path: string, signal: CallerActionContext["signal"],
): Promise<Repository | undefined> {
  const result = await readWorktree(gitAt(ctx, path, {}, signal));
  if (result.root) {
    const { root } = result;
    const prefix = folderPrefix(await realpath(root), await realpath(path));
    return { root, prefix };
  }
  if (result.code === 128 && result.err.length === 1 &&
      result.err[0] === "fatal: not a git repository (or any of the parent directories): .git") return;
  // A plain folder on a mounted volume has a second diagnostic. Do not mask
  // any other Git errors or force discovery into a different filesystem.
  if (result.code === 128 && result.err.length === 2 &&
      /^fatal: not a git repository \(or any parent up to mount point .+\)$/.test(result.err[0]!) &&
      result.err[1] === "Stopping at filesystem boundary (GIT_DISCOVERY_ACROSS_FILESYSTEM not set).") return;
  throw new Error(`Git could not read the repository: ${result.err.join("\n") || `exit ${result.code}`}`);
}

/** Finds the worktree, or confirms Git metadata is absent from the folder and its parents. */
export async function inspectRepository(ctx: CallerActionContext, folder: string): Promise<Repository | undefined> {
  const path = folderPath(folder);
  if (!isFullLocalPath(path)) throw new Error("The folder path is not absolute.");
  const found = await lookupRepository(ctx, path, ctx.signal);
  if (found) return found;
  const resolved = await realpath(path);
  for (const dir of [resolved, ...ancestors(resolved)]) {
    const marker = await lstat(join(dir, ".git")).catch((cause) => {
      if (!isMissing(cause)) throw cause;
    });
    if (marker) throw new Error("Git metadata exists, but Git could not open the repository.");
  }
}

/** Change tracking is optional on devices without Git or a working tree. */
export async function repository(
  ctx: CallerActionContext, folder: string, signal = ctx.signal,
): Promise<Repository | undefined> {
  const path = folderPath(folder);
  if (!isFullLocalPath(path)) return;
  try {
    return await lookupRepository(ctx, path, signal);
  } catch (cause) {
    if (isMissing(cause) || (cause instanceof Error &&
        /git: not found|must be run in a work tree/.test(cause.message))) return;
    throw cause;
  }
}

export async function inspectHead(ctx: CallerActionContext, root: string): Promise<string | undefined> {
  const git = gitAt(ctx, root);
  const head = await git(["rev-parse", "--verify", "HEAD^{commit}"]);
  if (head.code === 0 && head.out[0]) return head.out[0];
  if (head.code !== 128 || head.err.length !== 1 || head.err[0] !== "fatal: Needed a single revision")
    throw new Error("Git could not verify the current commit.");
  const [ref] = await checked(git, ["symbolic-ref", "HEAD"]);
  if (ref?.startsWith("refs/heads/")) {
    const found = await git(["for-each-ref", "--format=%(refname)", ref]);
    if (found.code === 0 && !found.err.length && !found.out.includes(ref)) return;
  }
  throw new Error("Git could not verify the current commit.");
}

export function folderPath(folder: string): string {
  const home = process.env.HOME ?? process.env.USERPROFILE ?? homedir();
  const expanded = folder === "~" ? home : folder.startsWith("~/") ? join(home, folder.slice(2)) : folder;
  return isFullLocalPath(expanded) ? nativePath(expanded) : expanded;
}

export function folderPrefix(root: string, path: string): string {
  return gitRelativePath(root, path);
}

const MAX_NEW_FILE_BYTES = 100_000_000;

// Code sync applies the same limit in its version tree builder.
async function maxFileBytes(ctx: CallerActionContext): Promise<number> {
  const override = await ctx.env("TOKAMAQ_SYNC_MAX_FILE_BYTES").catch(() => null) ?? "";
  const bytes = Number(override);
  return /^[0-9]+$/.test(override) && Number.isSafeInteger(bytes) && bytes > 0 ? bytes : MAX_NEW_FILE_BYTES;
}
const gitEscapes: Record<string, string> = {
  a: "\x07",
  b: "\b",
  f: "\f",
  n: "\n",
  r: "\r",
  t: "\t",
  v: "\v",
  "\\": "\\",
  '"': '"',
};

function decodeGitPath(path: string) {
  if (!path.startsWith('"')) return Buffer.from(path);
  return Buffer.from(
    path
      .slice(1, -1)
      .replace(/\\([0-7]{3}|.)/g, (_, code: string) =>
        code.length === 3 ? String.fromCharCode(parseInt(code, 8)) : gitEscapes[code]!,
      ),
    "latin1",
  );
}

async function oversized(git: Git, root: string, pathsInScope: string[], limit: number) {
  // The process API is line based. Git's quoted paths preserve embedded
  // newlines and non-ASCII bytes, and Git accepts the same quoting on stdin.
  const paths = await checked(git, ["ls-files", "--others", "--exclude-standard", ...pathsInScope]);
  const parent = Buffer.from(root.endsWith(sep) ? root : root + sep);
  const excluded: { pathspec: string; name: string }[] = [];
  for (const path of paths) {
    const bytes = decodeGitPath(path);
    const file = await lstat(Buffer.concat([parent, bytes])).catch((cause: unknown) => {
      if (!isMissing(cause)) throw cause;
    });
    if (!file?.isFile() || file.size <= limit) continue;
    const magic = ":(exclude,literal)";
    const pathspec = path.startsWith('"') ? `"${magic}${path.slice(1)}` : magic + path;
    excluded.push({ pathspec, name: bytes.toString() });
  }
  return excluded;
}

function quotePathspec(pathspec: string): string {
  const escapes: Record<string, string> = { "\\": "\\\\", '"': '\\"', "\r": "\\r", "\n": "\\n" };
  return `"${pathspec.replace(/[\\"\r\n]/g, (char) => escapes[char]!)}"`;
}

async function stageFiles(git: Git, { root, prefix }: Repository, limit: number) {
  const pathspec = prefix ? `:(top,literal)${prefix}/` : undefined;
  const pathsInScope = pathspec ? ["--", pathspec] : [];
  if (prefix) {
    // --no-index still checks the directory rule when it contains tracked files.
    const ignore = await git(["check-ignore", "--no-index", "-q", "--", `./${prefix}/`]);
    if (ignore.code === 0) {
      const tracked = await checked(git, ["ls-files", ...pathsInScope]);
      if (tracked.length) await checked(git, ["add", "-u", ...pathsInScope]);
      return [];
    }
    if (ignore.code !== 1) throw new Error(`Git could not check-ignore: ${ignore.err.join("\n")}`);
  }
  const excluded = await oversized(git, root, pathsInScope, limit);
  if (!excluded.length) {
    await checked(git, ["add", "-A", ...pathsInScope]);
  } else {
    const pathspecs = excluded.map((file) => file.pathspec);
    if (pathspec) pathspecs.unshift(quotePathspec(pathspec));
    await checked(git, ["add", "-A", "--pathspec-from-file=-"], pathspecs.join("\n") + "\n");
  }
  return excluded.map((file) => file.name);
}

async function seedIndex(repoGit: Git, git: Git, root: string, index: string, hasHead: boolean) {
  if (!hasHead) {
    await checked(git, ["read-tree", "--empty"]);
    return;
  }
  const indexPath = (await checked(repoGit, ["rev-parse", "--git-path", "index"])).join("\n");
  const copied = await cp(resolveGitPath(root, indexPath), index, { preserveTimestamps: true }).then(
    () => true,
    (cause: unknown) => {
      if (isMissing(cause)) return false;
      throw cause;
    },
  );
  if (copied) {
    // Keep cached stat data for unchanged HEAD entries; drop staged additions
    // and reset staged edits. An unmerged index can refuse this operation.
    const reset = await git(["read-tree", "-m", "HEAD"]);
    if (reset.code === 0) {
      const flags = await checked(git, ["ls-files", "-v"]);
      // An index can explicitly tell Git to skip checks for individual files.
      if (!flags.some((line) => /^[a-zS] /.test(line))) return;
    }
    await unlink(index);
  }
  await checked(git, ["read-tree", "HEAD"]);
}

async function latest(git: Git, threadId: string): Promise<string | undefined> {
  const refs = await checked(git, [
    "rev-list",
    "--no-walk=unsorted",
    "--parents",
    `--glob=${threadRefs(threadId)}/turns/*`,
  ]);
  // The ids are random and commits from the same second tie on time. The tip
  // is the one snapshot that no other snapshot names as its parent.
  const commits = refs.map((line) => line.split(" "));
  const parents = new Set(commits.flatMap(([, ...parents]) => parents));
  return commits.find(([id]) => id && !parents.has(id))?.[0];
}

/**
 * Builds a commit from the selected folder through a temporary index and publishes its hidden ref.
 * After uses its own before as parent. Before continues the thread's chain, starting from HEAD
 * (or a root commit in an unborn worktree).
 */
export async function snapshot(
  ctx: CallerActionContext,
  target: TurnSnapshot & Repository & { signal: CallerActionContext["signal"] },
  phase: "before" | "after",
  before?: string,
): Promise<string> {
  const { root, threadId, turnId, signal } = target;
  const dir = await mkdtemp(join(tmpdir(), "tokamaq-index-"));
  try {
    const index = join(dir, "index");
    const git = gitAt(
      ctx,
      root,
      {
        GIT_INDEX_FILE: index,
        GIT_AUTHOR_NAME: "Tokamaq",
        GIT_AUTHOR_EMAIL: "snapshots@tokamaq.invalid",
        GIT_COMMITTER_NAME: "Tokamaq",
        GIT_COMMITTER_EMAIL: "snapshots@tokamaq.invalid",
      },
      signal,
    );
    const head = await git(["rev-parse", "--verify", "--quiet", "HEAD"]);
    if (head.code !== 0 && head.code !== 1) throw new Error("Git could not read HEAD");
    await seedIndex(gitAt(ctx, root, {}, signal), git, root, index, head.code === 0);
    const excluded = await stageFiles(git, target, await maxFileBytes(ctx));
    const [tree] = await checked(git, ["write-tree"]);
    const parent = before ?? (await latest(git, threadId)) ?? head.out[0];
    // Keep omitted filenames alongside the snapshot, on this computer only.
    const note = excluded.length ? `\n${JSON.stringify(excluded)}\n` : "";
    const [commit] = await checked(
      git,
      ["commit-tree", tree!, ...(parent ? ["-p", parent] : []), "--no-gpg-sign", "-F", "-"],
      `Tokamaq turn ${phase}\n${note}`,
    );
    await checked(git, ["update-ref", "--no-deref", `${turnRefs(threadId, turnId)}/${phase}`, commit!]);
    return commit!;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** Finds the persisted snapshot for this exact turn, even after a restart. */
export async function snapshotRef(
  ctx: CallerActionContext,
  { root, threadId, turnId, signal }: TurnSnapshot & { signal: CallerActionContext["signal"] },
  phase: "before" | "after" = "before",
) {
  const result = await gitAt(
    ctx,
    root,
    {},
    signal,
  )(["rev-parse", "--verify", "--quiet", `${turnRefs(threadId, turnId)}/${phase}`]);
  if (result.code === 1 && result.err.length === 0) return;
  if (result.code !== 0) throw new Error(`Git could not read the ${phase} snapshot: ${result.err.join("\n")}`);
  return result.out[0];
}

export const AFTER_SNAPSHOT_WARNING = "Couldn't save this turn's code";

/** Removes this thread's snapshot refs, leaving other Git refs in place. */
export async function deleteSnapshots(
  ctx: CallerActionContext,
  { root, threadId }: Omit<TurnSnapshot, "turnId">,
  signal = ctx.signal,
): Promise<void> {
  const git = gitAt(ctx, root, {}, signal);
  const prefix = `${threadRefs(threadId)}/turns/`;
  const refs = (await checked(git, ["for-each-ref", "--format=%(refname)", prefix])).filter(
    (ref) => ref.startsWith(prefix) && /^[A-Za-z0-9_-]+\/(before|after)$/.test(ref.slice(prefix.length)),
  );
  if (refs.length) {
    await checked(
      git,
      ["update-ref", "--no-deref", "--stdin"],
      refs.map((ref) => `delete ${ref}\n`).join(""),
    );
  }
}

/** Reads omitted filenames and detects a missing after ref, without storing server data. */
export async function snapshotNotice(ctx: CallerActionContext, { root, threadId, turnId }: TurnSnapshot) {
  const git = gitAt(ctx, root);
  const prefix = turnRefs(threadId, turnId);
  const messages = await checked(git, [
    "for-each-ref",
    "--format=%(refname)%00%(contents:body)",
    `${prefix}/`,
  ]);
  const omitted = new Set<string>();
  let before = false;
  let after = false;
  for (const line of messages) {
    const [ref, note] = line.split("\0");
    if (ref === `${prefix}/before`) before = true;
    else if (ref === `${prefix}/after`) after = true;
    else continue;
    if (note) for (const name of JSON.parse(note) as string[]) omitted.add(name);
  }
  return before || after
    ? { omitted: [...omitted], warning: before && !after ? AFTER_SNAPSHOT_WARNING : null }
    : null;
}
