const windowsVolume = /^(?:[a-z]:[\\/]|[\\/]{2}[^\\/]+[\\/]+[^\\/]+)/i;

export function worktreePathKey(path: string) {
  const windows = windowsVolume.test(path);
  const clean = windows ? path.replaceAll("\\", "/").replace(/^\/\/\?\/UNC\//i, "//")
    .replace(/^\/\/\?\/(?=[a-z]:\/)/i, "") : path;
  const volume = windows && clean.startsWith("//") ? "//" : clean.startsWith("/") ? "/" : "";
  return volume + clean.split("/").filter(Boolean).join("/").toLowerCase();
}

export function absoluteWorktreePath(path: string) {
  const windows = windowsVolume.test(path);
  const parts = path.split(windows ? /[\\/]/ : "/");
  return (windows || path.startsWith("/")) && !/[\0\r\n]/.test(path) &&
    !parts.some((part) => part === "." || part === "..");
}

export function joinWorktreePath(root: string, ...parts: string[]) {
  const sep = windowsVolume.test(root) && root.includes("\\") ? "\\" : "/";
  const suffix = parts.filter(Boolean).join(sep);
  return suffix ? root.replace(windowsVolume.test(root) ? /[\\/]+$/ : /\/+$/, "") + sep +
    (sep === "\\" ? suffix.replaceAll("/", sep) : suffix) : root;
}

export function worktreeSlug(text: string) {
  return text.trim().split("\n", 1)[0]!.toLowerCase().replace(/[^a-z0-9]+/g, "-")
    .slice(0, 32).replace(/^-|-$/g, "") || "thread";
}

export function worktreeTarget(data: string, repoRoot: string, gitCommonDir: string, digest: string, slug: string, key: string) {
  const name = repoRoot.split(windowsVolume.test(repoRoot) ? /[\\/]/ : "/").filter(Boolean).at(-1)?.replace(/:$/, "") ?? "repo";
  return {
    path: joinWorktreePath(data, "worktrees", `${name}-${digest}`, key),
    branch: `tokamaq/${slug}-${key.slice(0, 12)}`,
    gitDir: joinWorktreePath(gitCommonDir, "worktrees", key),
  };
}
