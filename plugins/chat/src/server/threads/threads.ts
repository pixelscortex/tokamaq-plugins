import { splitImages } from "../../shared/media";
import { textOf } from "../../shared/text";
import { runner, pluginOnly, v, type CallerActionContext, type DatabaseReader, type Doc, type Id, type MutationContext } from "@tokamaq/sdk";
import { threadDeletedLocal, threadDeletedServer } from "../../contracts";
import { api } from "../_generated/api";
import { internal } from "../_generated/internal";
import { DEFAULT_TITLE, mutation, nonempty, query, thread, threadCreatorId, type Model } from "../_functions";

export const setArchived = mutation({
  args: { threadId: v.id("threads"), archived: v.boolean() },
  handler: async ({ db, auth }, { threadId, archived }) => {
    await creatorsThread(db, threadId, auth.user.id, "change its archive status");
    await db.patch(threadId, { archived });
  },
});

export const list = query({
  handler: ({ db }) => db.query("threads").withIndex("by_updatedAt").order("desc").collect(),
});

/** One thread, for the creator's Runner to find its folder. */
export const get = query({
  description: "Read the current thread and its title.",
  args: { threadId: v.id("threads") },
  handler: ({ db }, { threadId }) => db.get(threadId),
});

/** Who started a thread, named as on its first message; null once the thread is gone. */
export const creator = query({
  args: { threadId: v.id("threads") },
  handler: async ({ db }, { threadId }): Promise<{ id: string; name?: string } | null> => {
    const current = await db.get(threadId);
    if (!current) return null;
    const id = threadCreatorId(current);
    const first = await db
      .query("messages")
      .withIndex("by_threadId_createdAt", (q) => q.eq("threadId", threadId))
      .first();
    return first?.author?.id === id ? { id, name: first.author.name } : { id };
  },
});

/**
 * Creates a thread with its first message. There are no empty threads: the
 * window keeps an unsent thread to itself until this first Send.
 * `{ kind: "own" }` is "No folder": the creator's Runner makes that folder
 * (`folders:resolve`) before anything works in it.
 */
// Folder paths never cross the workspace boundary, even during creation.
const startArgs = {
  scope: v.optional(v.object({ surface: v.string(), projectId: v.optional(v.string()) })),
  text: v.string(),
  folder: v.optional(v.object({ kind: v.literal("own") })),
  localFolder: v.optional(v.union(v.literal("chosen"), v.literal("worktree"))),
};

export const start = mutation({
  args: startArgs,
  handler: (ctx, input) => startThread(ctx, input),
});

export const startTask = pluginOnly(mutation({
  args: { ...startArgs, delegatedBy: v.optional(v.object({ id: v.string(), name: v.string() })) },
  async handler(ctx, { delegatedBy, ...input }) {
    const parentId = ctx.call.threadId;
    if (!parentId) throw new Error("A task needs a parent thread");
    const parent = await creatorsThread(ctx.db, parentId, ctx.auth.user.id, "delegate from it");
    if (parent.parentThreadId) throw new Error("A child thread cannot delegate");
    return startThread(ctx, { ...input, scope: parent.scope }, parentId, delegatedBy && {
      id: delegatedBy.id.slice(0, 200), name: delegatedBy.name.replace(/\s+/g, " ").trim().slice(0, 120),
    });
  },
}));

async function startThread(
  { db, auth }: MutationContext<Model>,
  { text, localFolder, scope }: { text: string; scope?: { surface: string; projectId?: string }; localFolder?: "chosen" | "worktree" },
  parentThreadId?: Id<"threads">,
  delegatedBy?: { id: string; name: string },
) {
  if (scope && (!/^[a-z][a-z0-9.-]{0,63}$/.test(scope.surface) ||
      (scope.projectId !== undefined && !/^(?:[a-z][a-z0-9.-]*\/projects:)?[a-zA-Z0-9_:.-]{1,200}$/.test(scope.projectId)))) {
    throw new Error("Invalid thread scope");
  }
  const content = nonempty(text);
  const now = Date.now();
  const threadId = await db.insert("threads", {
    title: titleFrom(content),
    ...(scope && { scope }),
    ...(parentThreadId && { parentThreadId }),
    folder: { kind: "own" },
    folderDevice: auth.device.id,
    ...(localFolder && { localFolder }),
    createdBy: auth.user.id,
    createdAt: now,
    updatedAt: now,
  });
  const messageId = await db.insert("messages", {
    threadId,
    role: "user",
    author: { id: auth.user.id, name: auth.user.name },
    parts: [{ type: "text", text: content }],
    ...(parentThreadId && { taskPrompt: true as const }),
    ...(parentThreadId && delegatedBy?.name && { delegatedBy }),
    status: parentThreadId ? "queued" : "complete",
    createdAt: now,
  });
  return { threadId, messageId };
}

/** The first line of the first message, cut to a title's length. */
function titleFrom(text: string) {
  const line = (splitImages(text).text || "Image").split("\n", 1)[0]!.replace(/[\p{Cc}\p{Bidi_Control}]/gu, "").trim();
  return Array.from(line).slice(0, 80).join("");
}

export const rename = mutation({
  description: "Replace this thread’s title when the member asks for a new one.",
  args: { threadId: v.id("threads"), title: v.string() },
  handler: async (ctx, { threadId, title }) => {
    const { db } = ctx;
    await creatorsThread(db, threadId, ctx.auth.user.id, "rename it");
    return db.patch(threadId, { title: nonempty(title), updatedAt: Date.now() });
  },
});

/** Longer than a short name, so a thread titled with a sentence gets one. */
const NAME_WORDS = 5;
const NAME_LENGTH = 60;

/** Whether the thread still has the long title Chat cut from its first message. */
export const unnamed = query({
  args: { threadId: v.id("threads") },
  handler: async ({ db }, { threadId }) => {
    const current = await db.get(threadId);
    if (!current || !(await automaticTitle(db, current))) return false;
    return current.title === DEFAULT_TITLE || current.title.split(/\s+/).length > NAME_WORDS;
  },
});

/**
 * The agent's name for the thread its turn runs in. It replaces only the title
 * Chat made, never one a person or an earlier turn chose, and it does not count
 * as activity, so the thread keeps its place in the list.
 */
export const name = mutation({
  description: "Give this thread a short name for the sidebar: 2 to 5 words that say what the work is. Only replaces the automatic title.",
  args: { title: v.string() },
  handler: async ({ db, auth, call }, { title }) => {
    if (!call.threadId) throw new Error("Only an agent's turn can name its thread");
    const threadId = call.threadId as Id<"threads">;
    const current = await creatorsThread(db, threadId, auth.user.id, "rename it");
    if (!(await automaticTitle(db, current))) return { named: false };
    const line = nonempty(title.replace(/[\p{Cc}\p{Bidi_Control}\s]+/gu, " "));
    await db.patch(threadId, { title: Array.from(line).slice(0, NAME_LENGTH).join("").trim() });
    return { named: true };
  },
});

async function automaticTitle(db: DatabaseReader<Model>, current: Doc<Model, "threads">) {
  if (current.title === DEFAULT_TITLE) return true;
  const first = await db
    .query("messages")
    .withIndex("by_threadId_createdAt", (q) => q.eq("threadId", current._id))
    .first();
  if (!first) return false;
  const text = textOf(first);
  // `start` titles a thread with the first line; the first `post` to an untitled one uses the whole text.
  return current.title === titleFrom(text) ||
    current.title === Array.from(splitImages(text).text || "Image").slice(0, 80).join("");
}

/** Only register the authenticated device; no path or supplied device id crosses the wire. */
export const linkDevice = mutation({
  args: { threadId: v.id("threads") },
  async handler({ db, auth }, { threadId }) {
    const current = await creatorsThread(db, threadId, auth.user.id, "attach a folder to it");
    if (current.folderDevice === auth.device.id) throw new Error("This device already owns the original checkout.");
    const devices = current.linkedDevices ?? [];
    if (!devices.includes(auth.device.id)) await db.patch(threadId, { linkedDevices: [...devices, auth.device.id] });
  },
});

export const remove = mutation({
  args: { threadId: v.id("threads") },
  handler: async (ctx, { threadId }) => {
    const { db } = ctx;
    const current = await creatorsThread(db, threadId, ctx.auth.user.id, "delete it");
    for (const hook of await threadDeletedServer.list()) await hook.after({ threadId });
    const devices = new Set(current.linkedDevices ?? []);
    if (current.folderDevice) devices.add(current.folderDevice);
    for (const deviceId of devices) {
      await db.insert("cleanupRequests", { threadId, userId: ctx.auth.user.id, deviceId });
    }
    for (const message of await db
      .query("messages")
      .withIndex("by_threadId_createdAt", (q) => q.eq("threadId", threadId))
      .collect()) {
      await db.delete(message._id);
    }
    return db.delete(threadId);
  },
});

export const pendingCleanup = query({
  handler: async ({ db, auth }) => (await db.query("cleanupRequests")
    .withIndex("by_caller_thread", (q) => q.eq("userId", auth.user.id).eq("deviceId", auth.device.id))
    .collect()).map((request) => request.threadId),
});

/** Only this caller may retire a cleanup request addressed to their own device. */
export const acknowledgeCleanup = mutation({
  args: { threadId: v.id("threads") },
  async handler({ db, auth }, { threadId }) {
    const row = await db.query("cleanupRequests").withIndex("by_caller_thread", (q) =>
      q.eq("userId", auth.user.id).eq("deviceId", auth.device.id).eq("threadId", threadId)).first();
    if (row) await db.delete(row._id);
  },
});

/** A remote delete can only clean the device that owns the binding. */
async function cleanLocal(ctx: CallerActionContext, threadId: Id<"threads">) {
    const binding = await ctx.runQuery(internal["folder-data"].get, { threadId });
    let cleaned = true;
    const warnings: string[] = [];
    function cleanupFailed(cause: unknown) {
      cleaned = false;
      // oxlint-disable-next-line no-console -- The Runner worker sends this warning to the client log.
      console.warn("chat: could not remove local thread data", cause);
    }
    try {
      const hooks = await threadDeletedLocal.list(ctx, {
        onUnavailable: ({ message }) => cleanupFailed(message),
      });
      const folder = binding?.path;
      const folderOrigin = binding?.origin;
      const event = {
        threadId, ...(folder === undefined ? {} : { folder }),
        ...(folderOrigin === undefined ? {} : { folderOrigin }),
      };
      await Promise.all(
        hooks.map(async (hook) => {
          try {
            const warning = await hook.after(event);
            if (warning) warnings.push(warning);
          } catch (cause) {
            cleanupFailed(cause);
          }
        }),
      );
    } catch (cause) {
      cleanupFailed(cause);
    }
    if (cleaned) await ctx.runMutation(internal["folder-data"].forget, { threadId }).catch(cleanupFailed);
    if (cleaned) await ctx.runMutation(api.threads.acknowledgeCleanup, { threadId });
    if (!cleaned) warnings.push("The thread was deleted, but some of its local data couldn't be removed.");
    return warnings;
}

export const cleanupPending = runner.action({
  handler: async (ctx) => {
    const warnings: string[] = [];
    for (const threadId of await ctx.runQuery(api.threads.pendingCleanup, {}))
      warnings.push(...await cleanLocal(ctx, threadId));
    return warnings;
  },
});

export const removeLocal = runner.action({
  args: { threadId: v.id("threads") },
  async handler(ctx, { threadId }) {
    await ctx.runMutation(api.threads.remove, { threadId });
    if (!(await ctx.runQuery(api.threads.pendingCleanup, {})).includes(threadId)) return null;
    const warnings = await cleanLocal(ctx, threadId);
    return warnings.length ? { warning: warnings.join(" ") } : null;
  },
});

/** What the creator alone may do to a thread, as the refusal says it ("rename it"). */
type CreatorAction = "change its archive status" | "attach a folder to it" | "delegate from it" | "rename it" | "delete it";

/** The thread, if `userId` started it; otherwise refuses `action`. */
async function creatorsThread(
  db: DatabaseReader<Model>,
  threadId: Id<"threads">,
  userId: string,
  action: CreatorAction,
): Promise<Doc<Model, "threads">> {
  const current = await thread(db, threadId);
  if (threadCreatorId(current) !== userId)
    throw new Error(`Only the person who started this thread can ${action}`);
  return current;
}
