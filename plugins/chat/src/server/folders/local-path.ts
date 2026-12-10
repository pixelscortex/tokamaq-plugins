type PathModule = {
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
      const suffix = windows.slice(share[0].length);
      return share[1] + paths.resolve("C:\\" + suffix).slice(2);
    }
    return paths.resolve(windows);
  }
  return paths.resolve(value);
}

export function joinLocalPath(paths: PathModule, root: string, ...parts: string[]): string {
  return paths.sep === "\\" && /^[\\/]{2}/.test(root)
    ? nativePath([root, ...parts].join(paths.sep), paths)
    : paths.join(root, ...parts);
}
