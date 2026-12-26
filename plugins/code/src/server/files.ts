import * as fs from "node:fs/promises";
import * as path from "node:path";
import { runner, v, type CallerActionContext } from "@tokamaq/sdk";
import { detectLanguage, parseDiffChangedLines } from "../shared/files";
import { readRepoFile, resolveRepoFile } from "../local/files";
import { resolveThreadRepos, resolveThreadRoots } from "./repos";

const MAX_FILES_PER_REPO = 2500;
const SKIP_DIRS = new Set([".git", "node_modules", "dist", "target", ".next", ".turbo", ".cache", "build"]);

export type FileEntry = {
  readonly path: string;
  readonly modified: boolean;
};

export type RepoTree = {
  readonly name: string;
  readonly path: string;
  readonly primary: boolean;
  readonly branch: string | null;
  readonly isGit: boolean;
  readonly files: FileEntry[];
  readonly modifiedCount: number;
};

export type ReadFileResult = {
  readonly repoName: string;
  readonly repoPath: string;
  readonly filePath: string;
  readonly language: string;
  readonly content: string;
  readonly changedLines: number[];
  readonly truncated: boolean;
  readonly binary: boolean;
};

async function runGit(ctx: CallerActionContext, cwd: string, args: string[]): Promise<string | null> {
  try {
    const child = ctx.proc(["git", ...args], { cwd });
    child.closeInput();
    const out: string[] = [];
    const read = async () => {
      for await (const line of child.stdout) out.push(line);
    };
    const drainErr = async () => {
      for await (const _line of child.stderr) {
        // Ignore stderr for read-only listing/diff queries.
      }
    };
    const [code] = await Promise.all([child.exited, read(), drainErr()]);
    return code === 0 ? out.join("\n") : null;
  } catch {
    return null;
  }
}

async function walkDirectory(root: string, limit: number): Promise<string[]> {
  const results: string[] = [];
  const queue: string[] = [""];
  while (queue.length && results.length < limit) {
    const rel = queue.shift()!;
    const dir = rel ? path.join(root, rel) : root;
    const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (results.length >= limit) break;
      if (entry.isDirectory()) {
        if (!SKIP_DIRS.has(entry.name)) {
          queue.push(rel ? `${rel}/${entry.name}` : entry.name);
        }
      } else if (entry.isFile()) {
        results.push(rel ? `${rel}/${entry.name}` : entry.name);
      }
    }
  }
  return results.sort();
}

async function listRepoFiles(
  ctx: CallerActionContext,
  repoPath: string,
  isGit: boolean,
): Promise<{ files: FileEntry[]; modifiedCount: number }> {
  const modified = new Set<string>();
  let paths: string[] = [];

  if (isGit) {
    const [lsOut, statusOut] = await Promise.all([
      runGit(ctx, repoPath, ["ls-files", "--cached", "--others", "--exclude-standard"]),
      runGit(ctx, repoPath, ["status", "--porcelain", "-uall"]),
    ]);
    if (statusOut) {
      for (const raw of statusOut.split("\n")) {
        if (raw.length < 4) continue;
        const entry = raw.slice(3).trim();
        const file = entry.includes(" -> ") ? entry.split(" -> ").pop()! : entry;
        if (file) modified.add(file.replace(/^"|"$/g, ""));
      }
    }
    if (lsOut !== null) {
      paths = lsOut
        .split("\n")
        .map((line) => line.trim())
        .filter(Boolean)
        .slice(0, MAX_FILES_PER_REPO);
    }
  }

  if (!paths.length) {
    paths = await walkDirectory(repoPath, MAX_FILES_PER_REPO);
  }

  const seen = new Set(paths);
  for (const mod of modified) {
    if (!seen.has(mod) && paths.length < MAX_FILES_PER_REPO) {
      paths.push(mod);
      seen.add(mod);
    }
  }

  paths.sort((a, b) => a.localeCompare(b));
  const files = paths.map((filePath) => ({ path: filePath, modified: modified.has(filePath) }));
  return { files, modifiedCount: files.filter((f) => f.modified).length };
}

export const tree = runner.action({
  description: "List files and modified paths in the repositories attached to this thread.",
  args: { threadId: v.id("threads") },
  async handler(ctx, { threadId }): Promise<{ repos: RepoTree[] }> {
    const attached = await resolveThreadRepos(ctx, threadId);
    const repos = await Promise.all(
      attached.map(async (repo) => {
        const { files, modifiedCount } = await listRepoFiles(ctx, repo.path, repo.isGit);
        return { ...repo, files, modifiedCount };
      }),
    );
    return { repos };
  },
});

const fileArgs = { threadId: v.id("threads"), repoPath: v.string(), filePath: v.string() };

async function attachedRoot(ctx: CallerActionContext, { threadId, repoPath }: { threadId: import("@tokamaq/sdk").Id<"threads">; repoPath: string }) {
  const root = (await resolveThreadRoots(ctx, threadId)).find((candidate) => candidate.path === repoPath);
  if (!root) throw new Error("Repository is not attached to this thread.");
  return root;
}

export const read = runner.action({
  description: "Read a file by relative path in a repository attached to this thread. Use files__tree to find its repoPath.",
  args: fileArgs,
  async handler(ctx, input): Promise<ReadFileResult> {
    const repo = await attachedRoot(ctx, input);
    return {
      repoName: repo.name,
      repoPath: repo.path,
      filePath: input.filePath,
      language: detectLanguage(input.filePath),
      ...await readRepoFile(repo.path, input.filePath),
      changedLines: [],
    };
  },
});

/** Diff annotations are optional. A slow or missing Git process cannot hold up the file. */
export const changedLines = runner.action({
  args: fileArgs,
  async handler(ctx, input): Promise<number[]> {
    const repo = await attachedRoot(ctx, input);
    await resolveRepoFile(repo.path, input.filePath);
    const diff = await runGit(ctx, repo.path, ["--literal-pathspecs", "diff", "--no-ext-diff", "--no-textconv", "-U0", "--", input.filePath]);
    return diff ? parseDiffChangedLines(diff) : [];
  },
});
