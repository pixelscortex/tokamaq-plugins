import { baseRefNames } from "../shared/base-branch";
import type { CallerActionContext, Id } from "@tokamaq/sdk";
import { readGit, readGitUntil, threadRefs, turnRefs, type Repository } from "./git";

/** What one turn changed in the thread's folder: "after" minus "before". */
export interface TurnChange {
  readonly files: number;
  readonly added: number;
  readonly removed: number;
  /** How many of `files` are binary: they have no line counts. */
  readonly binary: number;
  /**
   * Set on the thread's first snapshot when an earlier turn ran without Git:
   * the number of files in the folder when tracking started. Null otherwise.
   */
  readonly tracking: number | null;
}

/** One changed file. Counts are 0 for a binary file. Paths are relative to the thread's folder. */
export interface ChangedFile {
  readonly path: string;
  readonly added: number;
  readonly removed: number;
  readonly binary: boolean;
}

export interface FileDiff extends ChangedFile {
  /**
   * The file's hunks as Git prints them, from the first `@@` line, without
   * colour. Null when the panel's line budget ran out before this file.
   */
  readonly patch: readonly string[] | null;
  /** True for the one file the budget cut part-way: `patch` holds only its first lines. */
  readonly partial: boolean;
  /** A change with no lines to show: a binary file, a mode change, an empty file added or deleted. */
  readonly note: string | null;
}

export interface TurnDiff {
  readonly files: readonly FileDiff[];
  readonly added: number;
  readonly removed: number;
  /** True when the diff was cut at `DIFF_LINE_LIMIT` hunk lines. */
  readonly cut: boolean;
}

/** The most hunk lines (`@@` headers and code) the review panel loads for one turn; the rest is listed, not shown. */
export const DIFF_LINE_LIMIT = 3000;
/** A longer line (minified code, data) is cut to this many characters and ends with "…". */
const DIFF_LINE_CHARS = 400;

type Turn = Repository & { threadId: Id<"threads">; turnId: string };

// Plumbing, so the person's diff settings (external tools, colour, renames) never apply.
function diffArgs({ prefix }: Repository, before: string, after: string, extra: string[]): string[] {
  return [
    "diff-tree",
    "-r",
    "--no-renames",
    "--no-ext-diff",
    "--no-textconv",
    ...(prefix ? [`--relative=${prefix}/`] : []),
    ...extra,
    before,
    after,
  ];
}

/** The before and after commits of a turn, or undefined when either was never saved. */
async function snapshots(ctx: CallerActionContext, turn: Turn) {
  const prefix = turnRefs(turn.threadId, turn.turnId);
  const found = new Map<string, string>();
  for (const line of await readGit(ctx, turn.root, [
    "for-each-ref",
    "--format=%(refname) %(objectname)",
    `${prefix}/`,
  ])) {
    const [ref, commit] = line.split(" ");
    if (ref && commit) found.set(ref, commit);
  }
  const before = found.get(`${prefix}/before`);
  const after = found.get(`${prefix}/after`);
  return before && after ? { before, after } : undefined;
}

/** Files the operating system writes on its own: Finder's .DS_Store, Windows' Thumbs.db and desktop.ini. */
const SYSTEM_FILES = new Set([".ds_store", "thumbs.db", "desktop.ini"]);

/** A path's folder ("" at the top) and name. */
function split(path: string): { folder: string; name: string } {
  const slash = path.lastIndexOf("/") + 1;
  return { folder: path.slice(0, slash), name: path.slice(slash) };
}

/**
 * Which changed files are the operating system's, never the agent's change:
 * left out of the counts, the card and the review panel. The names match in
 * any case. A "._name" file (macOS keeps a file's extra data in it on some
 * drives) counts only beside its "name", which a real file named like that
 * would not have.
 */
async function systemJunk(
  ctx: CallerActionContext,
  turn: Turn,
  commits: { before: string; after: string },
  files: readonly ChangedFile[],
): Promise<Set<string>> {
  const junk = new Set(
    files.filter((file) => SYSTEM_FILES.has(split(file.path).name.toLowerCase())).map((file) => file.path),
  );
  const doubles = files.filter(
    (file) => split(file.path).name.startsWith("._") && split(file.path).name.length > 2,
  );
  if (!doubles.length) return junk;
  const full = (path: string) => (turn.prefix ? `${turn.prefix}/${path}` : path);
  const sibling = (path: string) => {
    const { folder, name } = split(path);
    return folder + name.slice(2);
  };
  const present = new Set<string>();
  for (const commit of [commits.before, commits.after]) {
    const listed = await readGit(ctx, turn.root, [
      "ls-tree",
      "-r",
      "--name-only",
      "--full-tree",
      commit,
      "--",
      ...doubles.map((file) => `:(top,literal)${full(sibling(file.path))}`),
    ]);
    for (const path of listed) present.add(path);
  }
  for (const file of doubles) if (present.has(full(sibling(file.path)))) junk.add(file.path);
  return junk;
}

/** `git diff --numstat -z` rows: added, removed and path, NUL-terminated. */
async function changedFiles(ctx: CallerActionContext, turn: Turn, before: string, after: string) {
  const output = (await readGit(ctx, turn.root, diffArgs(turn, before, after, ["--numstat", "-z"]))).join(
    "\n",
  );
  const files: ChangedFile[] = [];
  for (const record of output.split("\0")) {
    const match = /^(-|\d+)\t(-|\d+)\t([\s\S]+)$/.exec(record);
    if (!match) continue;
    const binary = match[1] === "-";
    files.push({
      path: match[3]!,
      added: binary ? 0 : Number(match[1]),
      removed: binary ? 0 : Number(match[2]),
      binary,
    });
  }
  return files;
}

function sum(files: readonly ChangedFile[], key: "added" | "removed"): number {
  return files.reduce((total, file) => total + file[key], 0);
}

/**
 * The turn's counts for its change card. `ranEarlier` are the thread's earlier
 * turns whose agent ran: when one of them has no snapshot (it ran without Git)
 * and this turn's snapshot starts the thread's chain, tracking started here.
 */
export async function turnChange(
  ctx: CallerActionContext,
  turn: Turn,
  ranEarlier: readonly string[],
): Promise<TurnChange | null> {
  const saved = await snapshots(ctx, turn);
  if (!saved) return null;
  const all = await changedFiles(ctx, turn, saved.before, saved.after);
  const junk = await systemJunk(ctx, turn, saved, all);
  const files = all.filter((file) => !junk.has(file.path));
  const tracking =
    (await ranWithoutGit(ctx, turn, ranEarlier)) && (await startsChain(ctx, turn, saved.before))
      ? await fileCount(ctx, turn, saved.before)
      : null;
  return {
    files: files.length,
    added: sum(files, "added"),
    removed: sum(files, "removed"),
    binary: files.filter((file) => file.binary).length,
    tracking,
  };
}

/** Whether any of `turnIds` has no snapshot ref in this thread. */
async function ranWithoutGit(
  ctx: CallerActionContext,
  turn: Turn,
  turnIds: readonly string[],
): Promise<boolean> {
  if (!turnIds.length) return false;
  const saved = new Set(
    await readGit(ctx, turn.root, [
      "for-each-ref",
      "--format=%(refname)",
      `${threadRefs(turn.threadId)}/turns/`,
    ]),
  );
  return turnIds.some(
    (turnId) =>
      !saved.has(`${turnRefs(turn.threadId, turnId)}/before`) &&
      !saved.has(`${turnRefs(turn.threadId, turnId)}/after`),
  );
}

/** Whether `before` is the thread's first snapshot: its parent is not another snapshot of the thread. */
async function startsChain(ctx: CallerActionContext, turn: Turn, before: string): Promise<boolean> {
  const [, parent] =
    (await readGit(ctx, turn.root, ["rev-list", "--parents", "-1", before]))[0]?.split(" ") ?? [];
  if (!parent) return true;
  const snapshots = await readGit(ctx, turn.root, [
    "for-each-ref",
    "--format=%(objectname)",
    `${threadRefs(turn.threadId)}/turns/`,
  ]);
  return !snapshots.includes(parent);
}

async function fileCount(ctx: CallerActionContext, turn: Turn, commit: string): Promise<number> {
  const scope = turn.prefix ? ["--", `:(top,literal)${turn.prefix}/`] : [];
  const output = (
    await readGit(ctx, turn.root, ["ls-tree", "-r", "-z", "--name-only", commit, ...scope])
  ).join("\n");
  return output.split("\0").filter(Boolean).length;
}

type Section = { lines: string[]; header: string[]; inHunks: boolean };

/** What to say for a file whose change has no lines to show. */
function noteFor(file: ChangedFile, section: Section | undefined): string | null {
  if (file.binary) return "Binary file";
  const header = section?.header ?? [];
  const mode = (name: string) => header.find((line) => line.startsWith(name))?.slice(name.length);
  const from = mode("old mode ");
  const to = mode("new mode ");
  if (from && to) return `Mode changed from ${from} to ${to}`;
  if (section?.lines.length) return null;
  if (mode("new file mode ")) return "New empty file";
  if (mode("deleted file mode ")) return "Empty file deleted";
  return null;
}

/**
 * The turn's files with counts and their plain diffs, as `git diff before after`
 * shows them. At most `DIFF_LINE_LIMIT` hunk lines are read; the file being
 * read then is marked partial, and files after it keep their counts and get no patch.
 */
export async function changedPaths(ctx: CallerActionContext, turn: Turn) {
  const saved = await snapshots(ctx, turn);
  if (!saved) return null;
  const all = await changedFiles(ctx, turn, saved.before, saved.after);
  const junk = await systemJunk(ctx, turn, saved, all);
  return all.filter(({ path }) => !junk.has(path)).slice(0, 50).map(({ path }) => path);
}

export async function turnDiff(ctx: CallerActionContext, turn: Turn): Promise<TurnDiff | null> {
  const saved = await snapshots(ctx, turn);
  if (!saved) return null;
  const files = await changedFiles(ctx, turn, saved.before, saved.after);
  const junk = await systemJunk(ctx, turn, saved, files);
  // Sections come in the same order as the numstat rows: one per `diff --git` header.
  const sections: Section[] = [];
  let budget = DIFF_LINE_LIMIT;
  const complete = await readGitUntil(
    ctx,
    turn.root,
    diffArgs(turn, saved.before, saved.after, ["-p", "--no-color"]),
    (line) => {
      const current = sections.at(-1);
      // A code line can start with "diff --git " only after its +, - or space.
      if (line.startsWith("diff --git ")) sections.push({ lines: [], header: [], inHunks: false });
      else if (current && (current.inHunks || line.startsWith("@@"))) {
        if (budget === 0) return false;
        budget--;
        current.inHunks = true;
        current.lines.push(line.length > DIFF_LINE_CHARS ? `${line.slice(0, DIFF_LINE_CHARS)}…` : line);
      } else current?.header.push(line);
      return true;
    },
  );
  const cutAt = complete ? -1 : sections.length - 1;
  const shownFiles = files
    .map((file, index) => {
      const section = sections[index];
      const shown = !!section && (index !== cutAt || section.lines.length > 0);
      return {
        ...file,
        patch: shown ? section.lines : null,
        partial: index === cutAt && shown,
        note: shown ? noteFor(file, section) : null,
      };
    })
    // Paired with their sections first: the sections follow every numstat row.
    .filter((file) => !junk.has(file.path));
  return {
    files: shownFiles,
    added: sum(shownFiles, "added"),
    removed: sum(shownFiles, "removed"),
    cut: !complete,
  };
}

/** The checked-out branch, or the short commit when HEAD is detached. */
export async function currentBranch(ctx: CallerActionContext, { root }: Repository): Promise<string> {
  const [name] = await readGit(ctx, root, ["symbolic-ref", "--short", "-q", "HEAD"]).catch(() => []);
  if (name) return name;
  const [commit] = await readGit(ctx, root, ["rev-parse", "--short", "HEAD"]);
  return commit ?? "HEAD";
}

export interface RepoSummary {
  readonly branch: string;
  readonly added: number;
  readonly removed: number;
  /** New files Git does not track yet; their lines are not counted. */
  readonly untracked: number;
  /** Everything committed here is already in the branch it started from. */
  readonly merged: boolean;
}

/** What a worktree holds that its base branch does not, committed or not. */
export async function repoSummary(
  ctx: CallerActionContext, repo: Repository, base: { ref: string; commit: string },
): Promise<RepoSummary> {
  const { root } = repo;
  const one = (args: string[]) => readGit(ctx, root, args).then((lines) => lines[0]?.trim(), () => undefined);
  const [branch, head, bases] = await Promise.all([
    currentBranch(ctx, repo),
    one(["rev-parse", "HEAD"]),
    base.ref === "HEAD" ? [] : readGit(ctx, root, ["for-each-ref", "--format=%(refname)", ...baseRefNames(base.ref)]),
  ]);
  // Given several refs, Git answers with the newest commit HEAD shares with any of them.
  const shared = bases.length ? await one(["merge-base", "HEAD", ...bases]) : undefined;
  // After merging the base branch in, only this branch's own work counts.
  const from = shared ?? base.commit;
  const [stats, status] = await Promise.all([
    readGit(ctx, root, ["diff", "--no-ext-diff", "--no-textconv", "--no-renames", "--numstat", from]),
    readGit(ctx, root, ["status", "--porcelain", "--untracked-files=all"]),
  ]);
  let added = 0;
  let removed = 0;
  for (const line of stats) {
    const [plus, minus] = line.split("\t");
    added += Number(plus) || 0;
    removed += Number(minus) || 0;
  }
  return {
    branch, added, removed,
    untracked: status.filter((line) => line.startsWith("?? ")).length,
    merged: !status.length && head !== undefined && head === shared && head !== base.commit,
  };
}
