type PathModule = {
  dirname(value: string): string;
  isAbsolute(value: string): boolean;
  join(...parts: string[]): string;
  resolve(...parts: string[]): string;
  readonly sep: string;
};

/** A path with a volume on Windows. A leading slash alone depends on the current drive. */
export function isFullLocalPath(value: string, paths: PathModule): boolean {
  return paths.sep === "\\"
    ? /^(?:[a-z]:[\\/]|[\\/]{2}[^\\/]+[\\/]+[^\\/]+)/i.test(value)
    : paths.isAbsolute(value);
}

/** Normalize Git's spelling before comparing it with paths from the filesystem. */
export function nativePath(value: string, paths: PathModule): string {
  if (!isFullLocalPath(value, paths)) throw new Error("Expected a full path on this computer.");
  if (paths.sep === "\\") {
    const windows = value.replaceAll("/", "\\");
    const share = /^(\\\\(?:\?\\UNC\\)?[^\\]+\\[^\\]+)(?:\\+|$)/i.exec(windows);
    if (share) {
      // LLRT treats leading separators as relative to the current drive, even for UNC.
      // Normalize the suffix against a drive root, then restore the UNC volume.
      const suffix = windows.slice(share[0].length);
      return share[1] + paths.resolve("C:\\" + suffix).slice(2);
    }
    return paths.resolve(windows);
  }
  return paths.resolve(value);
}

export function joinLocalPath(paths: PathModule, root: string, ...parts: string[]): string {
  // LLRT's join drops one of the two leading separators of a Windows share.
  return paths.sep === "\\" && /^[\\/]{2}/.test(root)
    ? nativePath([root, ...parts].join(paths.sep), paths)
    : paths.join(root, ...parts);
}

export function resolveGitPath(root: string, value: string, paths: PathModule): string {
  if (isFullLocalPath(value, paths)) return nativePath(value, paths);
  return nativePath(root + paths.sep + value, paths);
}

type GitResult = { code: number; out: string[] };

/** Git emits one path, which can itself contain a newline. Preserve it as printed. */
export async function readWorktree<T extends GitResult>(run: (args: string[]) => Promise<T>, paths: PathModule) {
  const result = await run(["rev-parse", "--show-toplevel"]);
  const output = result.out.join("\n");
  return { ...result, root: result.code === 0 && output ? nativePath(output, paths) : undefined };
}

function caseKey(value: string, paths: PathModule) {
  return paths.sep === "\\" ? value.toLowerCase() : value;
}

function comparablePath(value: string, paths: PathModule): string {
  const local = nativePath(value, paths);
  if (paths.sep !== "\\") return local;
  // The host's realpath may retain a verbatim volume prefix where Git omits it.
  return local.replace(/^\\\\\?\\UNC\\/i, "\\\\").replace(/^\\\\\?\\(?=[a-z]:\\)/i, "");
}

export function pathKey(value: string, paths: PathModule): string {
  return caseKey(comparablePath(value, paths), paths);
}

export function samePath(a: string, b: string, paths: PathModule): boolean {
  return isFullLocalPath(a, paths) && isFullLocalPath(b, paths) && pathKey(a, paths) === pathKey(b, paths);
}

export function gitPath(value: string, paths: PathModule): string {
  return paths.sep === "\\" ? value.replaceAll("\\", "/") : value;
}

/** A Git pathspec inside this worktree, preserving the file's case. */
export function gitRelativePath(root: string, value: string, paths: PathModule): string {
  const base = comparablePath(root, paths);
  const target = comparablePath(value, paths);
  if (caseKey(base, paths) === caseKey(target, paths)) return "";
  const prefix = base.endsWith(paths.sep) ? base : base + paths.sep;
  if (caseKey(target.slice(0, prefix.length), paths) !== caseKey(prefix, paths))
    throw new Error("A path is outside the Git worktree.");
  return gitPath(target.slice(prefix.length), paths);
}

/** Enclosing directories from nearest first, stopping at the volume root. */
export function* ancestors(value: string, paths: PathModule): Generator<string> {
  let current = nativePath(value, paths);
  while (true) {
    const parent = paths.dirname(current);
    if (parent === current || !isFullLocalPath(parent, paths)) return;
    const next = nativePath(parent, paths);
    if (next.length >= current.length) return;
    yield next;
    current = next;
  }
}

/** The file's parents strictly below the worktree root. Reject paths outside it. */
export function parentsWithin(root: string, file: string, paths: PathModule): string[] {
  if (!gitRelativePath(root, file, paths)) throw new Error("Expected a file below the Git worktree root.");
  const parents: string[] = [];
  for (const parent of ancestors(file, paths)) {
    if (samePath(root, parent, paths)) return parents;
    parents.push(parent);
  }
  throw new Error("A path is outside the Git worktree.");
}

/** Bind the caller's own path module without importing it into a server bundle. */
export function localPaths(paths: () => PathModule) {
  return {
    ancestors: (value: string) => ancestors(value, paths()),
    gitPath: (value: string) => gitPath(value, paths()),
    gitRelativePath: (root: string, value: string) => gitRelativePath(root, value, paths()),
    isFullLocalPath: (value: string) => isFullLocalPath(value, paths()),
    join: (root: string, ...parts: string[]) => joinLocalPath(paths(), root, ...parts),
    nativePath: (value: string) => nativePath(value, paths()),
    parentsWithin: (root: string, file: string) => parentsWithin(root, file, paths()),
    pathKey: (value: string) => pathKey(value, paths()),
    readWorktree: <T extends GitResult>(run: (args: string[]) => Promise<T>) => readWorktree(run, paths()),
    resolveGitPath: (root: string, value: string) => resolveGitPath(root, value, paths()),
    samePath: (a: string, b: string) => samePath(a, b, paths()),
  };
}
