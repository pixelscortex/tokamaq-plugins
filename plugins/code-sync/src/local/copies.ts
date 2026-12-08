/// <reference types="node" />
import { withoutRemoteCredentials } from "../remote";
import { fail, isFailure, type CallerActionContext, type Id } from "@tokamaq/sdk";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, realpath, rename, rm, stat } from "node:fs/promises";
import { basename, dirname, isAbsolute } from "node:path";
import { fileURLToPath } from "node:url";
import { isFullLocalPath, join, pathKey, readWorktree, resolveGitPath, samePath } from "./paths";
import { api } from "../server/_generated/api";
import type { BaseState } from "../server/schema";
import { folderPath, git, gitError } from "./git";
import { destination, pinDestination, dropPosition, dropUpdate, key } from "./journal";

type RemoteBase = Extract<BaseState, { kind: "remote" }>;

function baseNotPushed(commit: string) {
  return fail("BaseNotPushed", { message: `The creator has to push commit ${commit.slice(0, 8)} before you can get the code.` });
}

function unreachable(remote: string, result: { err: string[] }) {
  return fail("RemoteUnreachable", { remote, message: gitError(result, "Could not reach the Git remote.") });
}

function stripRemote(remote: string) {
  return remote.trim().replace(/\/+$/, "").replace(/\.git$/, "");
}

async function remoteKey(root: string, url: string) {
  const value = withoutRemoteCredentials(url.trim());
  const local = value.startsWith("file://") ? fileURLToPath(value)
    : isFullLocalPath(value) || !value.includes(":") ? resolveGitPath(root, value)
    : null;
  if (local === null) return stripRemote(value);
  return stripRemote(pathKey(await realpath(local).catch(() => local)));
}

function defaultPath(threadId: string, remote: string) {
  const data = process.env.TOKAMAQ_APP_DATA_DIR;
  if (!data || !isAbsolute(data)) return null;
  const key = threadId.slice(threadId.lastIndexOf(":") + 1).replace(/[^A-Za-z0-9_-]/g, "_");
  const segment = stripRemote(remote).split(/[\\/:]/).at(-1) ?? "";
  const name = segment.replace(/[^A-Za-z0-9_.-]/g, "_");
  return join(data, "code-sync", "copies", key, name && name !== "." && name !== ".." ? name : "project");
}

async function exists(path: string) {
  return (await stat(path).catch(() => undefined))?.isDirectory() ?? false;
}

export async function pinFolder(ctx: CallerActionContext, threadId: Id<"threads">, input: string) {
  const expanded = folderPath(input.trim());
  if (!isFullLocalPath(expanded) || !await exists(expanded))
    return fail("NotAFolder", { message: "Choose an existing folder on this computer." });
  const parent = await realpath(expanded);
  await pinDestination(ctx, threadId, parent);
  return parent;
}

async function hasCommit(ctx: CallerActionContext, path: string, commit: string) {
  return (await git(ctx, path, ["cat-file", "-e", `${commit}^{commit}`])).code === 0;
}

async function checkout(ctx: CallerActionContext, path: string, commit: string) {
  const result = await git(ctx, path, ["checkout", "--quiet", "--detach", commit]);
  if (result.code !== 0) throw new Error(gitError(result, "Could not check out the thread's base commit."));
}

async function adopt(ctx: CallerActionContext, input: string, base: RemoteBase) {
  const expanded = folderPath(input.trim());
  if (!isFullLocalPath(expanded) || !await exists(expanded))
    return fail("NotAFolder", { message: "Choose an existing folder on this device." });
  const path = await realpath(expanded);
  const { root } = await readWorktree((args) => git(ctx, path, args));
  if (!root || !samePath(await realpath(root), path))
    return fail("NotAClone", { message: "Choose the root folder of a Git clone." });

  const expected = await remoteKey(path, base.remote);
  const listed = await git(ctx, path, ["remote"]);
  if (listed.code !== 0) throw new Error(gitError(listed, "Could not list Git remotes."));
  let matching: string | undefined;
  for (const name of listed.out) {
    const url = await git(ctx, path, ["remote", "get-url", "--", name]);
    if (url.code === 0 && url.out[0] && await remoteKey(path, url.out[0]) === expected) {
      matching = name;
      break;
    }
  }
  if (!matching) return fail("OtherProject", { message: "This clone's Git remotes do not match the thread's project." });

  const clean = await git(ctx, path, ["status", "--porcelain", "--untracked-files=all"]);
  if (clean.code !== 0) throw new Error(gitError(clean, "Could not check the clone for changes."));
  if (clean.out.length)
    return fail("NotClean", { message: "Commit or stash this clone's changes before using it for the thread." });

  if (!await hasCommit(ctx, path, base.commit)) {
    const fetched = await git(ctx, path, ["fetch", "--quiet", "--", matching]);
    if (fetched.code !== 0) return unreachable(base.remote, fetched);
    if (!await hasCommit(ctx, path, base.commit)) return baseNotPushed(base.commit);
  }
  await checkout(ctx, path, base.commit);
  return path;
}

async function clone(ctx: CallerActionContext, path: string, base: RemoteBase, pinned = false) {
  const parent = dirname(path);
  if (!pinned) await mkdir(parent, { recursive: true });
  const temp = pinned ? await mkdtemp(join(parent, "tokamaq-project-")) : join(parent, `.${basename(path)}.${randomUUID()}`);
  let keep = false;
  try {
    const cloned = await git(ctx, parent, ["clone", "--no-checkout", "--quiet", "--no-tags", "--", base.remote, temp]);
    if (cloned.code !== 0) return unreachable(base.remote, cloned);
    if (!await hasCommit(ctx, temp, base.commit)) return baseNotPushed(base.commit);
    await checkout(ctx, temp, base.commit);
    if (ctx.signal.aborted) throw new Error("Copy cancelled");
    if (pinned) { keep = true; return temp; }
    await rename(temp, path);
    return path;
  } finally {
    if (!keep) await rm(temp, { recursive: true, force: true });
  }
}

const gettingCopies = new Map<string, ReturnType<typeof prepareCopy>>();

export function getCopy(ctx: CallerActionContext, threadId: Id<"threads">, input?: string) {
  const caller = key(ctx.auth.user.id, ctx.auth.device.id, threadId);
  const current = gettingCopies.get(caller);
  // Wait for registration too: otherwise two clones race the atomic rename
  // or the second call can reset the first copy's version or journal.
  const operation = (async () => {
    await current?.catch(() => {});
    return prepareCopy(ctx, threadId, input);
  })().finally(() => {
    if (gettingCopies.get(caller) === operation) gettingCopies.delete(caller);
  });
  gettingCopies.set(caller, operation);
  return operation;
}

async function prepareCopy(ctx: CallerActionContext, threadId: Id<"threads">, input?: string) {
  const args = { threadId };
  const current = await ctx.runQuery(api.copies.mine, args);
  if (current && await exists(current.path)) return current;

  const base = await ctx.runQuery(api.bases.get, args);
  if (!base)
    return fail("NoBase", { message: "Ask the creator to open the thread or run a turn to record the project." });
  if (base.kind === "noGit")
    return fail("NoGit", { message: "This thread's folder is not a Git project." });
  if (base.kind === "noRemote")
    return fail("NoRemote", { message: "This project has no Git remote. Sharing code needs one." });

  const adopted = input !== undefined;
  let path;
  if (adopted) {
    path = await adopt(ctx, input, base);
  } else {
    const parent = await destination(ctx, threadId);
    const target = parent ? join(parent, "project") : defaultPath(threadId, base.remote);
    if (target === null)
      return fail("NoDataFolder", { message: "This device has no app data folder. Choose an existing clone instead." });
    path = await clone(ctx, target, base, parent !== null);
  }
  if (isFailure(path)) return path;
  const recorded = await ctx.runMutation(api.copies.record, { threadId, path, adopted });
  if (!isFailure(recorded)) {
    // A replacement copy starts at the base even when it reuses the old path.
    await dropPosition(ctx, threadId);
    await dropUpdate(ctx, threadId);
  }
  return recorded;
}
