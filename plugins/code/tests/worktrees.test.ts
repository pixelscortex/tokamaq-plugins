import { spawn, execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readdir, rename, rmdir, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import type { CallerActionContext } from "@tokamaq/sdk";
import { expect, test } from "vitest";
import { addWorktree, baseCommit, inspectFolder, locateWorktree, matchesWorktree, removeWorktree, restoreWorktree, worktreeTarget } from "../src/local/worktrees";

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

test("worktree paths and branches are derived from the repository and first line", () => {
  const root = join(tmpdir(), "My Repo");
  const target = worktreeTarget(tmpdir(), root, "  A Feature: With punctuation!\nOther", "1234abcd");
  expect(target.path).toMatch(/worktrees[/\\]My Repo-[a-f0-9]{8}[/\\]1234abcd$/);
  expect(target.branch).toBe("tokamaq/a-feature-with-punctuation-1234");
  expect(worktreeTarget(tmpdir(), root, "✨", "1234abcd").branch).toBe("tokamaq/thread-1234");
  expect(worktreeTarget(tmpdir(), root, "a".repeat(40), "1234abcd").branch).toBe(`tokamaq/${"a".repeat(32)}-1234`);
});

test("worktree retries adopt matching Git identity, restore committed code and never remove a dirty folder", async () => {
  const root = await mkdtemp(join(tmpdir(), "worktree unit "));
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
    const row = { ...inspected, baseCommit: base, ...worktreeTarget(root, repo, "first", "1234abcd") };
    await addWorktree(ctx, row);
    await addWorktree(ctx, row);
    expect(await matchesWorktree(ctx, row.path, row)).toBe(true);
    await expect(addWorktree(ctx, { ...row, branch: "unrelated" })).rejects.toThrow("does not match");
    expect(git(row.path, "status", "--porcelain")).toBe("");
    await writeFile(join(row.path, "file"), "worktree only");
    expect(await removeWorktree(ctx, row)).toBe(false);
    git(row.path, "add", "file");
    git(row.path, "-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-m", "second");
    const moved = join(root, "moved");
    await rename(row.path, moved);
    await expect(locateWorktree(ctx, row, repo)).rejects.toThrow("worktree root");
    expect(await locateWorktree(ctx, row, moved)).toBe(await import("node:fs/promises").then((fs) => fs.realpath(moved)));
    await clear(moved);
    await restoreWorktree(ctx, row);
    expect(git(row.path, "show", "HEAD:file")).toBe("worktree only");
    expect(await removeWorktree(ctx, row)).toBe(true);
    expect(git(repo, "branch", "--list", row.branch)).toContain(row.branch);
    expect(git(repo, "status", "--porcelain")).toBe("M file");
  } finally {
    await clear(root);
  }
});
