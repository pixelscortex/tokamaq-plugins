import { spawn, execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, readdir, realpath, rename, rmdir, symlink, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import type { CallerActionContext } from "@tokamaq/sdk";
import { expect, test } from "vitest";
import { repoSummary } from "../src/local/changes";
import { addWorktree, baseCommit, existingAncestor, inspectFolder, locateWorktree, matchesWorktree, removeWorktree, repairWorktree, repositoryDigest, restoreWorktree } from "../src/local/worktrees";
import { worktreeSlug, worktreeTarget } from "../src/shared/worktree-path";

const ctx = {
  signal: new AbortController().signal,
  proc(args: string[], options: { cwd: string; env: NodeJS.ProcessEnv }) {
    const child = spawn(args[0]!, args.slice(1), options);
    const exited = new Promise((resolve, reject) => {
      child.once("error", reject);
      child.once("close", resolve);
    });
    return {
      stdout: createInterface({ input: child.stdout }),
      stderr: createInterface({ input: child.stderr }),
      exited,
      closeInput: () => child.stdin.end(),
    };
  },
} as unknown as CallerActionContext;

async function clear(dir: string) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) await clear(path);
    else await unlink(path);
  }
  await rmdir(dir);
}

const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

test("worktree inspection does not report that a folder is non-Git when Git is unavailable", async () => {
  const cannotRun = { ...ctx, proc: () => { throw Object.assign(new Error("git unavailable"), { code: "ENOENT" }); } };
  await expect(inspectFolder(cannotRun, tmpdir())).rejects.toThrow("git unavailable");
});

test("a non-Git folder on a mounted disk can start a turn, but damaged metadata is refused", async () => {
  const root = await mkdtemp(join(tmpdir(), "worktree-mounted-"));
  const mounted = {
    ...ctx,
    proc: () => ({
      stdout: [],
      stderr: [
        "fatal: not a git repository (or any parent up to mount point /Volumes)",
        "Stopping at filesystem boundary (GIT_DISCOVERY_ACROSS_FILESYSTEM not set).",
      ],
      exited: Promise.resolve(128),
      closeInput() {},
    }),
  } as unknown as CallerActionContext;
  try {
    expect(await inspectFolder(mounted, root)).toBeNull();
    await mkdir(join(root, ".git"));
    await expect(inspectFolder(mounted, root)).rejects.toThrow("Git metadata exists");
  } finally {
    await clear(root);
  }
});

test("a broken Git directory is not a confirmed plain folder", async () => {
  const root = await mkdtemp(join(tmpdir(), "worktree-damaged-"));
  try {
    await mkdir(join(root, ".git"));
    await expect(inspectFolder(ctx, root)).rejects.toThrow("Git metadata exists");
  } finally {
    await clear(root);
  }
});

test("a link into a damaged repository is not a confirmed plain folder", async () => {
  const root = await mkdtemp(join(tmpdir(), "worktree-damaged-link-"));
  const repo = join(root, "repo");
  const subfolder = join(repo, "sub");
  const link = join(root, "link");
  try {
    await mkdir(join(repo, ".git"), { recursive: true });
    await mkdir(subfolder);
    await symlink(subfolder, link, "junction");
    await expect(inspectFolder(ctx, link)).rejects.toThrow("Git metadata exists");
  } finally {
    await clear(root);
  }
});

test("worktree paths and branches are derived from the repository and first line", () => {
  const root = join(tmpdir(), "My Repo");
  const target = (text: string) => worktreeTarget(tmpdir(), root, join(root, ".git"), repositoryDigest(root), worktreeSlug(text), "1234abcd1234abcd");
  expect(target("  A Feature: With punctuation!\nOther").path).toMatch(/worktrees[/\\]My Repo-[a-f0-9]{8}[/\\]1234abcd1234abcd$/);
  expect(target("  A Feature: With punctuation!\nOther").branch).toBe("tokamaq/a-feature-with-punctuation-1234abcd1234");
  expect(target("✨").branch).toBe("tokamaq/thread-1234abcd1234");
  expect(target("a".repeat(40)).branch).toBe(`tokamaq/${"a".repeat(32)}-1234abcd1234`);
});

test("worktree retries adopt matching Git identity, restore committed code and never remove a dirty folder", async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "worktree unit ")));
  const repo = join(root, "repo");
  try {
    await mkdir(repo);
    git(repo, "init", "-b", "main");
    expect(await inspectFolder(ctx, repo)).toBeNull();
    await writeFile(join(repo, "file"), "first");
    git(repo, "add", "file");
    git(repo, "-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-m", "first");
    await writeFile(join(repo, "file"), "parent only");
    const inspected = (await inspectFolder(ctx, repo))!;
    expect(inspected.dirty).toBe(1);
    const base = await baseCommit(ctx, repo, "main");
    await expect(baseCommit(ctx, repo, "main~0")).rejects.toThrow("No local branch");
    const target = worktreeTarget(root, repo, inspected.gitCommonDir, repositoryDigest(repo), "first", "1234abcd1234abcd");
    const row = { ...inspected, baseCommit: base, ...target, reservedPath: target.path };
    await addWorktree(ctx, row);
    await addWorktree(ctx, row);
    expect(await matchesWorktree(ctx, row.path, row)).toBe(true);
    await expect(addWorktree(ctx, { ...row, branch: "unrelated" })).rejects.toThrow("does not match");
    await expect(addWorktree(ctx, { ...row, gitDir: row.gitDir + "-different" })).rejects.toThrow("does not match");
    expect(git(row.path, "status", "--porcelain")).toBe("");
    await writeFile(join(row.path, "file"), "worktree only");
    expect(await removeWorktree(ctx, row, [])).toBe(false);
    git(row.path, "add", "file");
    git(row.path, "-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-m", "second");
    const moved = join(root, "moved");
    await rename(row.path, moved);
    await expect(locateWorktree(ctx, row, repo)).rejects.toThrow("worktree root");
    expect(await locateWorktree(ctx, row, moved)).toBe(await realpath(moved));
    await repairWorktree(ctx, row, moved);
    await clear(moved);
    const relocated = { ...row, path: moved };
    const recovery = worktreeTarget(root, repo, inspected.gitCommonDir, repositoryDigest(repo), "first", "4321abcd4321abcd");
    await restoreWorktree(ctx, relocated, recovery);
    expect(git(moved, "show", "HEAD:file")).toBe("worktree only");
    expect(await removeWorktree(ctx, { ...relocated, gitDir: recovery.gitDir }, [])).toBe(true);
    expect(git(repo, "branch", "--list", row.branch)).toContain(row.branch);
    expect(git(repo, "status", "--porcelain")).toBe("M file");
  } finally {
    await clear(root);
  }
});

test("close keeps ignored bytes, in-progress Git operations and worktrees Git refuses to remove", async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "worktree close ")));
  const repo = join(root, "repo");
  try {
    await mkdir(repo);
    git(repo, "init", "-b", "main");
    await writeFile(join(repo, ".gitignore"), ".env\n");
    git(repo, "add", ".gitignore");
    git(repo, "-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-m", "first");
    const inspected = (await inspectFolder(ctx, repo))!;
    const base = await baseCommit(ctx, repo, "main");
    const target = worktreeTarget(root, repo, inspected.gitCommonDir, repositoryDigest(repo), "close", "1234abcd1234abcd");
    const row = { ...inspected, baseCommit: base, ...target, reservedPath: target.path };
    await addWorktree(ctx, row);
    const ignored = join(row.path, ".env");
    const bytes = Buffer.from([0, 0xff, 10, 0x42]);
    await writeFile(ignored, bytes);
    expect(await removeWorktree(ctx, row, [])).toBe(false);
    expect(await readFile(ignored)).toEqual(bytes);
    await unlink(ignored);

    const other = git(repo, "-c", "user.name=Test", "-c", "user.email=test@example.invalid",
      "commit-tree", "HEAD^{tree}", "-p", base, "-m", "same tree");
    git(row.path, "-c", "user.name=Test", "-c", "user.email=test@example.invalid", "merge", "--no-ff", "--no-commit", other);
    expect(git(row.path, "status", "--porcelain", "--untracked-files=all", "--ignored")).toBe("");
    expect(await removeWorktree(ctx, row, [])).toBe(false);
    expect(git(row.path, "rev-parse", "MERGE_HEAD")).toBe(other);
    git(row.path, "merge", "--abort");

    git(repo, "worktree", "lock", row.path);
    expect(await removeWorktree(ctx, row, [])).toBe(false);
    expect(git(row.path, "rev-parse", "HEAD")).toBe(base);
    git(repo, "worktree", "unlock", row.path);
    expect(await removeWorktree(ctx, row, [], "settle")).toBe(true);
    expect(git(repo, "rev-parse", row.branch)).toBe(base);
  } finally {
    await clear(root);
  }
});

test("finding a worktree parent stops after the filesystem root", async () => {
  const root = join(tmpdir(), "absent", "app-data");
  const checked: string[] = [];
  await expect(existingAncestor(root, async (path) => {
    checked.push(path);
    if (checked.length > 30) throw new Error("walk repeated");
    return false;
  })).rejects.toThrow("filesystem root is unavailable");
  expect(new Set(checked).size).toBe(checked.length);
  expect(checked.at(-1)).toMatch(/^(?:[a-z]:)?[/\\]$/i);
});

test("a thread's counts leave out work that origin has and the local base branch does not", async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "worktree-stale-base-")));
  const repo = join(root, "repo");
  const commit = async (name: string, text: string) => {
    await writeFile(join(repo, name), text);
    git(repo, "add", name);
    git(repo, "-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-m", name);
    return git(repo, "rev-parse", "HEAD");
  };
  try {
    await mkdir(repo);
    git(repo, "init", "-b", "main");
    const base = { ref: "main", commit: await commit("first.txt", "1\n") };
    const summary = () => repoSummary(ctx, { root: repo, prefix: "" }, base);
    git(repo, "checkout", "-b", "work");
    const upstream = await commit("upstream.txt", "1\n2\n3\n");
    // Nothing is known of origin: all of it is this thread's work.
    expect(await summary()).toMatchObject({ added: 3, merged: false });

    // The thread took in what origin has; main here was never pulled.
    git(repo, "update-ref", "refs/remotes/origin/main", upstream);
    expect(await summary()).toMatchObject({ added: 0, removed: 0, merged: true });
    await commit("own.txt", "1\n");
    expect(await summary()).toMatchObject({ added: 1, removed: 0, merged: false });

    // The other way round: main here is ahead of origin.
    git(repo, "update-ref", "refs/remotes/origin/main", base.commit);
    git(repo, "update-ref", "refs/heads/main", upstream);
    expect(await summary()).toMatchObject({ added: 1, removed: 0, merged: false });
  } finally {
    await clear(root);
  }
});
