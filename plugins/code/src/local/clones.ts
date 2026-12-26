/// <reference types="node" />
import { randomUUID } from "node:crypto";
import { mkdir, realpath, rename, rm } from "node:fs/promises";
import { dirname } from "node:path";
import type { CallerActionContext } from "@tokamaq/sdk";
import { parseRemote, type Remote } from "../shared/remote";
import { cloneRepository, readGit } from "./git";
import { join } from "./paths";
import { serial } from "./serial";
import { existingPath } from "./worktrees";

async function holds(ctx: CallerActionContext, path: string, remote: Remote) {
  const [mark, url] = await Promise.all([
    readGit(ctx, path, ["config", "--local", "--get", "tokamaq.managed"]).catch(() => []),
    readGit(ctx, path, ["config", "--local", "--get", "remote.origin.url"]).catch(() => []),
  ]);
  return mark[0] === "true" && parseRemote(url[0] ?? "")?.key === remote.key;
}

/** Clones beside `path` and moves the finished copy there, so a failed download leaves nothing that looks usable. */
async function cloneTo(ctx: CallerActionContext, remote: Remote, path: string) {
  await mkdir(dirname(path), { recursive: true });
  const partial = `${path}.${randomUUID().slice(0, 8)}.partial`;
  try {
    await cloneRepository(ctx, remote.urls, partial).catch((cause: Error) => {
      throw new Error(`Couldn’t get ${remote.label}: ${cause.message} Check the address, and that “git clone ${remote.urls[0]}” works in a terminal.`);
    });
    const [head] = await readGit(ctx, partial, ["rev-parse", "--verify", "--quiet", "HEAD"]).catch(() => []);
    if (!head) throw new Error(`${remote.label} has no commits yet. Push a first commit, then add it.`);
    await rename(partial, path);
  } finally {
    await rm(partial, { recursive: true, force: true });
  }
}

/** Tokamaq's copy of a repository, made on first use. Projects share it. */
export function ensureClone(ctx: CallerActionContext, root: string, remote: Remote): Promise<string> {
  return serial(`clone:${remote.key}`, async () => {
    const base = join(root, ...remote.folder);
    for (let n = 1; n <= 20; n++) {
      const path = n === 1 ? base : `${base}-${n}`;
      if (!await existingPath(path)) await cloneTo(ctx, remote, path);
      else if (!await holds(ctx, path, remote)) continue;
      return realpath(path);
    }
    throw new Error(`There is no free folder for ${remote.label} in ${dirname(base)}.`);
  });
}

/** Makes a copy again where the project expects it, after its folder was deleted. */
export function restoreClone(ctx: CallerActionContext, path: string, remote: Remote): Promise<void> {
  return serial(`clone:${remote.key}`, async () => {
    if (!await existingPath(path)) await cloneTo(ctx, remote, path);
  });
}
