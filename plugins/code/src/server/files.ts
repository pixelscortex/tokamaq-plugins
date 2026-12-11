import * as fs from "node:fs/promises";
import * as path from "node:path";
import { randomUUID } from "node:crypto";
import { action, v, type CallerActionContext } from "@tokamaq/sdk";
import { detectLanguage, parseDiffChangedLines } from "../shared/files";
import { resolveThreadRepos } from "./repos";

const MAX_FILES_PER_REPO = 2500;
const MAX_READ_BYTES = 512 * 1024;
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

const GRAMMAR_URLS: Readonly<Record<string, string>> = {
  typescript: "https://unpkg.com/tree-sitter-wasms@0.1.13/out/tree-sitter-typescript.wasm",
  tsx: "https://unpkg.com/tree-sitter-wasms@0.1.13/out/tree-sitter-tsx.wasm",
  javascript: "https://unpkg.com/tree-sitter-wasms@0.1.13/out/tree-sitter-javascript.wasm",
  rust: "https://unpkg.com/tree-sitter-wasms@0.1.13/out/tree-sitter-rust.wasm",
  json: "https://unpkg.com/tree-sitter-wasms@0.1.13/out/tree-sitter-json.wasm",
  css: "https://unpkg.com/tree-sitter-wasms@0.1.13/out/tree-sitter-css.wasm",
  html: "https://unpkg.com/tree-sitter-wasms@0.1.13/out/tree-sitter-html.wasm",
  python: "https://unpkg.com/tree-sitter-wasms@0.1.13/out/tree-sitter-python.wasm",
  go: "https://unpkg.com/tree-sitter-wasms@0.1.13/out/tree-sitter-go.wasm",
  toml: "https://unpkg.com/tree-sitter-wasms@0.1.13/out/tree-sitter-toml.wasm",
  yaml: "https://unpkg.com/tree-sitter-wasms@0.1.13/out/tree-sitter-yaml.wasm",
  bash: "https://unpkg.com/tree-sitter-wasms@0.1.13/out/tree-sitter-bash.wasm",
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

export const tree = action({
  on: "caller",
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

export const read = action({
  on: "caller",
  args: { threadId: v.id("threads"), repoPath: v.string(), filePath: v.string() },
  async handler(ctx, { threadId, repoPath, filePath }): Promise<ReadFileResult> {
    const attached = await resolveThreadRepos(ctx, threadId);
    const normalizedRepo = repoPath.replace(/[\\/]+$/, "");
    const repo = attached.find((r) => r.path === normalizedRepo);
    if (!repo) throw new Error("Repository is not attached to this thread.");

    const resolvedRoot = path.resolve(repo.path);
    const resolvedFile = path.resolve(resolvedRoot, filePath);
    if (resolvedFile !== resolvedRoot && !resolvedFile.startsWith(resolvedRoot + path.sep)) {
      throw new Error("Path escapes the repository folder.");
    }

    const handle = await fs.open(resolvedFile, "r");
    let content = "";
    let truncated = false;
    let binary = false;
    try {
      const stat = await handle.stat();
      truncated = stat.size > MAX_READ_BYTES;
      const toRead = Math.min(stat.size, MAX_READ_BYTES);
      const buffer = Buffer.alloc(toRead);
      const { bytesRead } = await handle.read(buffer, 0, toRead, 0);
      const slice = buffer.subarray(0, bytesRead);
      if (slice.includes(0)) {
        binary = true;
      } else {
        content = slice.toString("utf8");
      }
    } finally {
      await handle.close();
    }

    let changedLines: number[] = [];
    if (repo.isGit && !binary) {
      const diffOut = await runGit(ctx, repo.path, ["diff", "-U0", "--", filePath]);
      if (diffOut) changedLines = parseDiffChangedLines(diffOut);
    }

    return {
      repoName: repo.name,
      repoPath: repo.path,
      filePath,
      language: detectLanguage(filePath),
      content,
      changedLines,
      truncated,
      binary,
    };
  },
});

export const grammar = action({
  on: "caller",
  args: { language: v.string() },
  async handler(_ctx, { language }): Promise<{ base64: string } | null> {
    const url = GRAMMAR_URLS[language];
    const dataDir = process.env.TOKAMAQ_APP_DATA_DIR;
    if (!url || !dataDir) return null;

    const dir = path.join(dataDir, "grammars");
    const target = path.join(dir, `tree-sitter-${language}.wasm`);
    const cached = await fs.readFile(target).catch(() => null);
    if (cached && cached.byteLength > 0) {
      return { base64: cached.toString("base64") };
    }

    try {
      const response = await fetch(url);
      if (!response.ok) return null;
      const bytes = Buffer.from(await response.arrayBuffer());
      if (!bytes.byteLength) return null;
      await fs.mkdir(dir, { recursive: true });
      const staging = `${target}.${randomUUID()}`;
      await fs.writeFile(staging, bytes);
      try {
        await fs.rename(staging, target);
      } catch {
        await fs.unlink(staging).catch(() => {});
      }
      return { base64: bytes.toString("base64") };
    } catch {
      return null;
    }
  },
});
