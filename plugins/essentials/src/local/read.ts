/// <reference types="node" />
import { isAbsolute, relative, resolve, sep } from "node:path";
import { lstat, open, realpath } from "node:fs/promises";
import { format } from "../shared/paths";

function inside(root: string, path: string) {
  const name = relative(root, path);
  if (!name || isAbsolute(name) || name === ".." || name.startsWith(".." + sep))
    throw new Error("This link is outside the thread folder.");
}

export async function readPart(folder: string, file: string, offset: number) {
  if (!Number.isSafeInteger(offset) || offset < 0) throw new Error("Invalid preview offset.");
  const path = resolve(folder, file);
  inside(folder, path);
  const root = await realpath(folder);
  const target = await realpath(path);
  inside(root, target);
  if (!(await lstat(target)).isFile()) throw new Error("Choose a regular file.");
  const handle = await open(target, "r");
  try {
    const info = await handle.stat();
    if (!info.isFile() || await realpath(path) !== target) throw new Error("The file changed. Try again.");
    const kind = format(path);
    const limit = kind.startsWith("video/") ? 64 : kind === "pdf" || kind.startsWith("image/") ? 16 : 2;
    if (info.size > limit * 1024 * 1024) throw new Error("Preview limit is " + limit + " MB for this format.");
    if (offset > info.size) throw new Error("The file changed. Try again.");
    const bytes = Buffer.alloc(Math.min(384 * 1024, info.size - offset));
    const { bytesRead } = await handle.read(bytes, 0, bytes.length, offset);
    if (bytesRead !== bytes.length) throw new Error("The file changed. Try again.");
    return {
      path: relative(folder, path).split(sep).join("/"), size: info.size,
      revision: [info.ino, info.size, info.mtimeMs].join("-"), data: bytes.toString("base64"),
    };
  } finally {
    await handle.close();
  }
}
