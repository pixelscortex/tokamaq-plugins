/// <reference types="node" />
import { action, fail, v, type AuthContext, type Id } from "@tokamaq/sdk";
import { mkdir, realpath, stat } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import pathModule, { isAbsolute, join } from "node:path";
import { isFullLocalPath, joinLocalPath, nativePath } from "@tokamaq-plugin/support/paths";
import { memberFolders } from "../../contracts";
import { api } from "../_generated/api";
import { query } from "../_functions";
import { ownsFolder } from "./folder";

async function suppliedFolder(threadId: Id<"threads">, auth: AuthContext): Promise<string | null> {
  const request = { threadId, userId: auth.user.id, deviceId: auth.device.id };
  for (const provider of await memberFolders.list()) {
    const path = await provider.folderFor(request);
    if (path !== null) return path;
  }
  return null;
}

/** Whether the caller owns the thread folder here or has a supplied folder on this device. */
export const callerFolder = query({
  args: { threadId: v.id("threads") },
  handler: async ({ db, auth }, { threadId }): Promise<
    { kind: "creator" } | { kind: "member"; path: string } | null
  > => {
    const thread = await db.get(threadId);
    if (!thread) return null;
    if (ownsFolder(thread, auth)) return { kind: "creator" };
    const path = await suppliedFolder(threadId, auth);
    return path === null ? null : { kind: "member", path };
  },
});

/** Read only the folder associated with this caller's device, without creating it. */
export const deviceFolder = query({
  args: { threadId: v.id("threads") },
  handler: async (ctx, { threadId }): Promise<string | null> => {
    const thread = await ctx.db.get(threadId);
    if (!thread) return null;
    if (ownsFolder(thread, ctx.auth)) return thread.folder?.path ?? null;
    return suppliedFolder(threadId, ctx.auth);
  },
});

/**
 * The folder a thread works in on this device, ready to use. Other members
 * get their supplied folder, or null if they have none. For the creator,
 * a "No folder" thread's own folder,
 * `<app data>/no-project/threads/<thread>`, is made and stored the first time
 * it is asked for. The window asks right after
 * the first Send, before announcing it; anything that works in the folder
 * (an agent's turn) asks again, so it never starts without one.
 */
export const resolve = action({
  on: "caller",
  args: { threadId: v.id("threads") },
  handler: async (ctx, { threadId }) => {
    const thread = await ctx.runQuery(api.threads.get, { threadId });
    if (!thread) throw new Error("Thread no longer exists");
    if (!ownsFolder(thread, ctx.auth)) {
      const supplied = await ctx.runQuery(api.folders.deviceFolder, { threadId });
      return supplied === null ? null : expand(supplied);
    }
    const folder = thread.folder;
    if (folder?.kind === "chosen") {
      const path = expand(folder.path);
      if (thread.folderOrigin && (!path || !(await stat(path).catch(() => undefined))?.isDirectory()))
        throw new Error("This thread’s folder is missing or has moved. Restore or locate it in the thread header.");
      return path;
    }
    if (folder?.path !== undefined) {
      const path = expand(folder.path);
      if (path === null) return null;
      await mkdir(path, { recursive: true });
      return path;
    }
    // Threads from before folders existed work in a folder of their own, too.
    const data = appData();
    const path = join(data ?? join(tmpdir(), "tokamaq"), "no-project", "threads", folderKey(threadId));
    await mkdir(path, { recursive: true });
    // A temporary folder is not saved, so the thread gets a lasting one once the client
    // provides its data folder.
    if (data) await ctx.runMutation(api.threads.setFolder, { threadId, path });
    return path;
  },
});

/**
 * Turns a typed folder into the absolute path stored on a thread: expands `~`
 * and refuses anything that is not an existing folder on this computer.
 */
export const check = action({
  on: "caller",
  args: { path: v.string() },
  handler: async (_ctx, { path }) => {
    const full = expand(path.trim());
    if (full === null) return fail("NotFullPath", {});
    const found = await stat(full).catch(() => undefined);
    if (!found?.isDirectory()) return fail("NotAFolder", { path: full });
    return pathModule.sep === "\\" ? nativePath(await realpath(full), pathModule) : full;
  },
});

function expand(path: string): string | null {
  const full = path === "~" ? home() : path.startsWith("~/") ? joinLocalPath(pathModule, home(), path.slice(2)) : path;
  return isFullLocalPath(full, pathModule) ? nativePath(full, pathModule) : null;
}

function home(): string {
  return process.env.HOME ?? process.env.USERPROFILE ?? homedir();
}

/** The client's data folder; without one (a client that did not set it) a thread's own
 *  folder is a temporary one, so Send and the agent's turn still work. */
function appData(): string | undefined {
  const path = process.env.TOKAMAQ_APP_DATA_DIR;
  if (path && isAbsolute(path)) return path;
  // oxlint-disable-next-line no-console -- The Runner worker sends console output to the client's log.
  console.warn("chat: the client did not provide its data folder; using a temporary folder");
  return undefined;
}

/** A thread id ("chat/threads:k5…") as one folder name that is valid on every system. */
function folderKey(threadId: string): string {
  return threadId.slice(threadId.lastIndexOf(":") + 1).replace(/[^A-Za-z0-9_-]/g, "_");
}
