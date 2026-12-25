import {
  fail,
  v,
  type AuthContext,
  type DatabaseReader,
  type DatabaseWriter,
  type ArgsOf,
  type Id,
  type MutationContext,
  type ObjectValue,
  type QueryContext,
} from "@tokamaq/sdk";
import { api as chat } from "plugin:chat/server";
import { agentTurnHistory } from "@tokamaq/sdk/agent-turn";
import { isSendersDevice } from "../shared/turn-shared";
import { FORCE_STOP_MS } from "../shared/turn-timing";
import { ACTIVE, mutation, query, view, type Model, type Output, type Turn, activeTurnOf, isActive } from "./_functions";
import { markWork, putStep, summary, thinkingTime } from "./_steps";
import { delegatedRows, recentSteps, thinkingPreview } from "./reply-rows";
import { save } from "./choices";
import { folderAccess, requireFolder } from "./folder-access";
import { append, jsonBytes, line, PLAN_BYTES, TASKS_MAX, TEXT_BYTES } from "./limits";
import { cancelQueuedTurn, markTurnStop } from "./stop-turn";
import { boundedError, delegatedPrompt } from "./task-limits";
import { childTask, stopParentTasks, taskEnded, taskStarted } from "./task-lifecycle";
import { access, progressFields, question, who } from "./schema";

/**
 * A turn's rows. The sender’s Runner (`run:turn`) calls these mutations on
 * the window's session. Running the agent and writing its reports are sender-device
 * operations. Any member who can see the thread may stop its turn, and members
 * with a folder may queue. Only the author can edit or cancel their queued turn.
 */

/** What one live answer may weigh, well under the 1 MiB frame; older turns drop off first. */
const ANSWER_BYTES = 512 * 1024;
/** As many turns as chat shows messages (it reads the latest 200). */
const REPLIES_MAX = 200;
const LONG_MESSAGE = "This message is too long to send to the agent. Shorten the message and try again.";

/** The thread's turns, oldest first, as windows see them. */
export const list = query({
  args: { threadId: v.string() },
  handler: async (ctx, { threadId }) => {
    if (!(await canSee(ctx, threadId))) return [];
    return (
      await ctx.db
        .query("turns")
        .withIndex("by_threadId_startedAt", (q) => q.eq("threadId", threadId))
        .collect()
    ).map((turn) => view(turn, ctx.auth));
  },
});

/** Whether the caller can run the thread's agent from this device. */
export const canRun = query({
  args: { threadId: v.string() },
  handler: async (ctx, { threadId }) => (await folderAccess(ctx, threadId)) !== null,
});

export const agentSettings = {
  agent: who,
  model: v.string(),
  /** The model as the agent names it for people ("Opus 5.5"); the reply's header shows it. */
  modelName: v.optional(v.string()),
  effort: v.optional(v.string()),
  speed: v.optional(v.string()),
  mode: v.optional(v.string()),
  access,
};

/** The turn holding the thread, including when it waits for an answer or is stopping. */
export const active = query({
  args: { threadId: v.string() },
  handler: async (ctx, { threadId }) => {
    if (!threadId || !(await canSee(ctx, threadId))) return null;
    const turn = await activeTurn(ctx.db, threadId);
    return turn && view(turn, ctx.auth);
  },
});

/** Only the sender's device can take the queue head. */
export const next = query({
  args: { threadId: v.string() },
  handler: async ({ db, auth }, { threadId }) => {
    if (await activeTurn(db, threadId)) return null;
    const queued = await firstQueued(db, threadId);
    return queued && isSendersDevice(queued, auth) ? view(queued, auth) : null;
  },
});

/** A draft must go through turn controls if either a running turn or a queue holds the thread. */
export const pending = query({
  args: { threadId: v.string() },
  handler: async (ctx, { threadId }) => {
    if (!threadId || !(await canSee(ctx, threadId))) return null;
    const holder = (await activeTurn(ctx.db, threadId)) ?? (await firstQueued(ctx.db, threadId));
    return holder && view(holder, ctx.auth);
  },
});

/** The heads this device can start, across threads, for the window's live queue subscription. */
export const ready = query({
  handler: async ({ db, auth }) => {
    const queued = await db
      .query("turns")
      .withIndex("by_state", (q) => q.eq("state", "queued"))
      .collect();
    const heads: ReturnType<typeof view>[] = [];
    const seen = new Set<string>();
    for (const turn of queued) {
      if (!isSendersDevice(turn, auth) || seen.has(turn.threadId)) continue;
      seen.add(turn.threadId);
      if (await activeTurn(db, turn.threadId)) continue;
      const head = await firstQueued(db, turn.threadId);
      if (head && isSendersDevice(head, auth)) heads.push(view(head, auth));
    }
    return heads;
  },
});

/** Stages the dashed message and its settings together, so reloading can't lose the queue. */
export const enqueue = mutation({
  args: { threadId: v.string(), text: v.string(), ahead: v.optional(v.boolean()), ...agentSettings },
  handler: async (ctx, { threadId, text, ahead, ...settings }) => {
    // Check folder access first, even when the thread is busy.
    await requireFolder(ctx, threadId);
    const running = ahead ? await activeTurn(ctx.db, threadId) : null;
    if (running) await markStop(ctx, running);
    const head = running ? await firstQueued(ctx.db, threadId) : null;
    const { messageId, createdAt } = await ctx
      .use(chat)
      .stageMessage({ threadId: threadId as ArgsOf<typeof chat.getThread>["threadId"], text });
    return queueMessage(ctx, threadId, messageId, settings, head ? Math.min(createdAt, head.startedAt - 1) : createdAt);
  },
});

export async function queueMessage(
  { db, auth }: MutationContext<Model>,
  threadId: string,
  messageId: string,
  settings: Pick<Turn, "agent" | "access" | "model" | "modelName" | "effort" | "speed" | "mode">,
  startedAt: number,
) {
  const { user, device } = auth;
  const turnId = await db.insert("turns", {
    threadId, messageId, ...settings,
    sender: { id: user.id, name: user.name, device: device.id },
    state: "queued", startedAt,
  });
  return { turnId, messageId };
}

/**
 * Everything the replies of a thread draw without being opened, in one live
 * query that every reply in the window shares: each turn (agent, model,
 * state, times, the actions count and the step in progress, tasks, plan,
 * usage) with its helper rows and delegated tasks. A running turn adds its
 * last few steps and, while it thinks, a short tail of the thinking
 * (`reply-rows.ts`). The whole thinking, every step and a helper's answer are
 * read when opened (`thinking`, `steps`, `helper`). The latest turns first
 * fill the answer; returned oldest first.
 */
export const replies = query({
  args: { threadId: v.string() },
  handler: async (ctx, { threadId }) => {
    if (!(await canSee(ctx, threadId))) return [];
    const turns = await ctx.db
      .query("turns")
      .withIndex("by_threadId_startedAt", (q) => q.eq("threadId", threadId))
      .order("desc")
      .take(REPLIES_MAX);
    const out = [];
    let remaining = ANSWER_BYTES;
    // A queued turn has no reply yet; the dashed message is chat's.
    for (const turn of turns) {
      if (!turn.replyId) continue;
      const helpers = (
        await ctx.db
          .query("steps")
          .withIndex("by_turnId_type_n", (q) => q.eq("turnId", turn._id).eq("type", "helper"))
          .collect()
      ).map(({ text, ...helper }) => ({ ...helper, hasText: text !== undefined }));
      const delegated = await delegatedRows(ctx.db, turn);
      const live = isActive(turn);
      const row = {
        ...view(turn, ctx.auth),
        helpers,
        delegated,
        ...thinkingPreview(turn),
        ...(live && {
          recentSteps: await recentSteps(ctx.db, turn._id, { from: turn.exchanges?.at(-1)?.mark?.steps }),
        }),
      };
      remaining -= jsonBytes(row);
      if (remaining < 0) break;
      out.push(row);
    }
    return out.reverse();
  },
});

/**
 * A turn's tool steps in order, for its opened actions line; the earliest drop off past the
 * answer's size. `from` and `to` (exclusive) limit them to one message of a steered reply.
 */
export const steps = query({
  args: { turnId: v.id("turns"), from: v.optional(v.number()), to: v.optional(v.number()) },
  handler: async (ctx, { turnId, from = 0, to = Number.MAX_SAFE_INTEGER }) => {
    if (!(await visibleTurn(ctx, turnId))) return null;
    const rows = await ctx.db
      .query("steps")
      .withIndex("by_turnId_type_n", (q) => q.eq("turnId", turnId).eq("type", "tool").gte("n", from).lt("n", to))
      .order("desc")
      .collect();
    const out = [];
    let remaining = ANSWER_BYTES;
    for (const row of rows) {
      remaining -= jsonBytes(row);
      if (remaining < 0) break;
      out.push(row);
    }
    return { steps: out.reverse(), omitted: rows.length - out.length };
  },
});

/** A turn's thinking, or one steered message's part of it, for its opened Thinking line. */
export const thinking = query({
  args: { turnId: v.id("turns"), from: v.optional(v.number()), to: v.optional(v.number()) },
  handler: async (ctx, { turnId, from, to }) =>
    (await visibleTurn(ctx, turnId))?.thinking?.slice(from, to).trim() ?? null,
});

/** Separate from the transcript and from the list of turn headers. The
 * producing device can follow its own newer local version while authorized. */
export const output = query({
  args: { turnId: v.id("turns") },
  async handler(ctx, { turnId }) {
    const turn = await visibleTurn(ctx, turnId);
    if (!turn?.replyId) return null;
    const producing = turn.outputVersion !== undefined && isActive(turn) && turn.stoppingAt === undefined;
    return {
      key: turnId,
      version: turn.outputVersion ?? 0,
      value: turn.text ?? "",
      ...(producing && isSendersDevice(turn, ctx.auth) && { producer: turn.sender.device }),
    };
  },
});

/** A helper's answer, for its opened row. */
export const helper = query({
  args: { stepId: v.id("steps") },
  handler: async (ctx, { stepId }) => {
    const step = await ctx.db.get(stepId);
    if (!step || step.type !== "helper" || !(await visibleTurn(ctx, step.turnId))) return null;
    return step.text ?? null;
  },
});

/** Whether the caller can see the thread: it is a thread chat shows them. */
async function canSee(ctx: QueryContext<Model> | MutationContext<Model>, threadId: string): Promise<boolean> {
  return (
    (await ctx.use(chat).getThread({ threadId: threadId as ArgsOf<typeof chat.getThread>["threadId"] })) !==
    null
  );
}

/** The turn, if it exists in a thread the caller can see. */
async function visibleTurn(
  ctx: QueryContext<Model> | MutationContext<Model>,
  turnId: Id<"turns">,
): Promise<Turn | null> {
  const turn = await ctx.db.get(turnId);
  return turn && (await canSee(ctx, turn.threadId)) ? turn : null;
}

/**
 * Begins a turn on the caller's own message, from the caller's device. Fails
 * with `Busy` while another turn holds the thread or a queued message is first,
 * and with `Answered` when the message already has a reply. Returns what the
 * agent gets: the prompt exactly as stored, the thread's earlier messages for
 * a fresh session, and the session to carry on when the thread's last turn
 * was the same agent's on this device. What the turn uses becomes the
 * thread's choices.
 *
 * For a new Send, settings are the sender's labels: `run:turn` checks them
 * against installed providers. A queued turn keeps its own settings.
 */
export const begin = mutation({
  args: {
    threadId: v.string(),
    messageId: v.string(),
    folder: v.optional(v.string()),
    /** New callers publish their output through the local Runner database. */
    published: v.optional(v.boolean()),
    /** Providers without a local channel do not fit history to its frame. */
    skipHistoryFit: v.optional(v.boolean()),
    ...agentSettings,
    /** Chat's reply capability, chosen by the Runner (mutations have no secret randomness). */
    replyToken: v.string(),
  },
  handler: async (ctx, { threadId, messageId, folder, published, skipHistoryFit, replyToken, ...settings }) => {
    const { user, device } = ctx.auth;
    const message = await ctx
      .use(chat)
      .readPrompt({ messageId: messageId as ArgsOf<typeof chat.writeReply>["messageId"] });
    if (!message || message.threadId !== threadId) throw new Error("That message is not in this thread");
    if (message.authorId !== user.id)
      throw new Error("Only the person who sent a message can begin its turn");
    const allowed = await requireFolder(ctx, threadId);
    if (published && folder !== undefined) throw new Error("Published turns require a Runner folder binding");
    if (!published && allowed.kind === "member" && folder !== allowed.path)
      throw new Error("That folder is not your folder for this thread");
    // A published turn never sends its path here. Still budget the prompt before
    // opening a reply; the Runner rechecks it with the real path and launch settings.
    const historyFolder = skipHistoryFit ? undefined : published ? "" : folder;
    const existing = await ctx.db
      .query("turns")
      .withIndex("by_messageId", (q) => q.eq("messageId", messageId))
      .first();
    if (existing && existing.state !== "queued") return fail("Answered", { turnId: existing._id });
    if (existing) checkSender(existing, ctx.auth);
    const running = await activeTurn(ctx.db, threadId);
    if (running) return busy(running);
    const queued = await firstQueued(ctx.db, threadId);
    if (queued && queued._id !== existing?._id) return busy(queued);
    const earlier = await lastTurn(ctx.db, threadId);
    if (existing) {
      const input = await handOver(ctx, existing, message, earlier, historyFolder, settings);
      if (!input) {
        await settleQueuedFailure(ctx, existing, LONG_MESSAGE);
        return { turnId: existing._id, state: "failed" as const };
      }
      await promoteQueued(ctx, existing, replyToken, published);
      return input;
    }
    const turnId = await ctx.db.insert("turns", {
      threadId,
      messageId,
      sender: { id: user.id, name: user.name, device: device.id },
      ...settings,
      ...(await openReply(ctx, threadId, settings.agent, replyToken, published)),
    });
    const turn = (await ctx.db.get(turnId))!;
    const input = await handOver(ctx, turn, message, earlier, historyFolder, settings);
    if (!input) throw new Error(LONG_MESSAGE);
    return input;
  },
});

/** Publish the model and settings resolved by discovery before handing off to the CLI. */
export const useDiscoveredSettings = mutation({
  args: {
    turnId: v.id("turns"),
    replyToken: v.string(),
    model: agentSettings.model,
    modelName: agentSettings.modelName,
    effort: agentSettings.effort,
    speed: agentSettings.speed,
    mode: agentSettings.mode,
    access,
  },
  handler: async (ctx, { turnId, replyToken, modelName, effort, speed, mode, ...settings }) => {
    const turn = await sendersRunningTurn(ctx, turnId);
    if (replyToken !== turn.replyToken) throw new Error("Cannot change settings for this reply");
    if (turn.stoppingAt !== undefined) return null;
    await update(ctx.db, turn, { ...settings, modelName, effort, speed, mode });
    await save(ctx, turn.threadId, {
      agent: turn.agent,
      ...settings,
      ...(effort !== undefined && { effort }),
      ...(speed !== undefined && { speed }),
      ...(mode !== undefined && { mode }),
    });
    return null;
  },
});

/**
 * What `begin` hands the Runner for the agent: the prompt, the earlier
 * messages and the session to carry on when the thread's last turn was this
 * agent's on this device. Keeps the turn's settings as the thread's choices.
 */
async function handOver(
  ctx: MutationContext<Model>,
  turn: Turn,
  message: { text: string; createdAt: number; delegatedBy?: { id: string; name: string } },
  earlier: Turn | undefined,
  folder: string | undefined,
  startSettings: Pick<Turn, "model" | "effort" | "speed" | "mode" | "access">,
) {
  const { agent, model, effort, speed, mode, access, sender } = turn;
  // A queued prompt is delivered now. Include posts made while it waited; chat skips staged rows.
  const cutoff = turn.state === "queued" ? {} : { before: message.createdAt };
  const history = await ctx.use(chat).historyBefore({
    threadId: turn.threadId as ArgsOf<typeof chat.getThread>["threadId"],
    ...cutoff,
  });
  const resume =
    earlier && earlier.agent.id === agent.id && earlier.sender.id === sender.id &&
    earlier.sender.device === sender.device && await ctx.use(chat).canResumeAfter({
      threadId: turn.threadId as ArgsOf<typeof chat.getThread>["threadId"],
      previousPrompt: earlier.messageId as ArgsOf<typeof chat.readPrompt>["messageId"],
      ...cutoff,
    }) ? earlier : undefined;
  const task = message.delegatedBy ? await childTask(ctx.db, turn) : null;
  const delegation = task && message.delegatedBy ? {
    taskId: task._id, parentThreadId: task.parentThreadId, parent: message.delegatedBy, workspace: task.workspace,
  } : undefined;
  const input = {
    turnId: turn._id,
    prompt: message.delegatedBy ? delegatedPrompt(message.text, message.delegatedBy, sender, delegation) : message.text,
    history,
    ...(resume?.outputVersion !== undefined && { resumeFrom: resume._id }),
    ...(resume?.sessionId && { sessionId: resume.sessionId, ...(resume.sessionHome && { sessionHome: resume.sessionHome }) }),
  };
  const {
    model: pickedModel,
    effort: pickedEffort,
    speed: pickedSpeed,
    mode: pickedMode,
    access: pickedAccess,
  } = startSettings;
  const fitting =
    folder === undefined
      ? history
      : agentTurnHistory({
          ...input,
          threadId: turn.threadId,
          folder,
          model: pickedModel,
          effort: pickedEffort,
          speed: pickedSpeed,
          mode: pickedMode,
          access: pickedAccess,
        });
  if (!fitting) return undefined;
  await save(ctx, turn.threadId, {
    agent,
    model,
    ...(effort === undefined ? {} : { effort }),
    ...(speed === undefined ? {} : { speed }),
    ...(mode === undefined ? {} : { mode }),
    access,
  });
  return { ...input, history: fitting, ...(delegation && { delegation }) };
}

/** The last turn that opened a reply; cancelled queued messages never ran the agent. */
async function lastTurn(db: DatabaseReader<Model>, threadId: string): Promise<Turn | undefined> {
  const recent = await db
    .query("turns")
    .withIndex("by_threadId_startedAt", (q) => q.eq("threadId", threadId))
    .order("desc")
    .take(50);
  return recent.find((turn) => turn.replyId !== undefined);
}

function busy(turn: Turn) {
  return fail("Busy", { turnId: turn._id, agent: turn.agent.name });
}

async function openReply(
  ctx: MutationContext<Model>,
  threadId: string,
  agent: Turn["agent"],
  replyToken: string,
  published?: boolean,
) {
  const replyId = await ctx.use(chat).startReply({
    threadId: threadId as ArgsOf<typeof chat.getThread>["threadId"],
    token: replyToken,
    author: { id: `agent:${agent.id}`, name: agent.name },
  });
  return {
    replyId, replyToken, state: "running" as const, startedAt: Date.now(),
    ...(published && { outputVersion: 0, progressVersion: 0 }),
  };
}

async function promoteQueued(ctx: MutationContext<Model>, turn: Turn, replyToken: string, published?: boolean) {
  await ctx
    .use(chat)
    .deliverMessage({ messageId: turn.messageId as ArgsOf<typeof chat.writeReply>["messageId"] });
  await ctx.db.patch(turn._id, await openReply(ctx, turn.threadId, turn.agent, replyToken, published));
  await taskStarted(ctx.db, turn);
}

/** The Runner reads the queued snapshot before choosing which provider to start. */
export const queuedForMessage = query({
  args: { messageId: v.string() },
  handler: async ({ db, auth }, { messageId }) => {
    const turn = await db
      .query("turns")
      .withIndex("by_messageId", (q) => q.eq("messageId", messageId))
      .first();
    return turn?.state === "queued" && isSendersDevice(turn, auth) ? view(turn, auth) : null;
  },
});

/** Finds the caller's queued turn for the controls under its staged message. */
export const ownQueued = query({
  args: { messageId: v.string() },
  handler: async ({ db, auth }, { messageId }) => {
    const turn = await db.query("turns").withIndex("by_messageId", (q) => q.eq("messageId", messageId)).first();
    return turn?.state === "queued" && turn.sender.id === auth.user.id ? turn._id : null;
  },
});

export const editQueued = mutation({
  args: { turnId: v.id("turns"), text: v.string() },
  handler: async (ctx, { turnId, text }) => {
    const turn = await authorsQueuedTurn(ctx, turnId);
    return ctx.use(chat).editStagedMessage({
      messageId: turn.messageId as ArgsOf<typeof chat.editStagedMessage>["messageId"],
      text,
    });
  },
});

export const cancelQueued = mutation({
  args: { turnId: v.id("turns") },
  handler: async (ctx, { turnId }) => {
    await cancelStaged(ctx, await authorsQueuedTurn(ctx, turnId));
    return null;
  },
});

async function authorsQueuedTurn(ctx: MutationContext<Model>, turnId: Id<"turns">) {
  const turn = await ctx.db.get(turnId);
  if (turn?.sender.id !== ctx.auth.user.id) throw new Error("Only the sender can change this queued turn");
  if (turn.state !== "queued") throw new Error("This turn is no longer queued");
  return turn;
}

/** Queued messages that would otherwise be left behind by this device. */
export const queuedForDevice = query({
  handler: async ({ db, auth }) =>
    (await queuedOn(db, auth)).map(({ threadId, agent }) => ({ threadId, agent: agent.name })),
});

/** Stop all pending messages for this device before stopping its active agents. */
export const stopQueued = mutation({
  handler: async (ctx) => {
    const queued = await queuedOn(ctx.db, ctx.auth);
    for (const turn of queued) await cancelStaged(ctx, turn);
    return queued.length;
  },
});

async function cancelStaged(ctx: MutationContext<Model>, turn: Turn) {
  await cancelQueuedTurn(ctx, turn);
  await taskEnded(ctx.db, turn, "stopped");
}

// Reads every queued turn and keeps this device's: there is no index on state and
// sender device. Queued turns are few (they run as soon as their thread is free),
// so this stays until a device-wide queue needs one.
async function queuedOn(db: DatabaseReader<Model>, auth: AuthContext) {
  return (
    await db
      .query("turns")
      .withIndex("by_state", (q) => q.eq("state", "queued"))
      .collect()
  ).filter((turn) => isSendersDevice(turn, auth));
}

/** A queued turn that can't launch should not block the rest of the queue. */
export const failQueued = mutation({
  args: { turnId: v.id("turns"), error: v.string() },
  handler: async (ctx, { turnId, error }) => {
    const turn = await ctx.db.get(turnId);
    if (!turn) return null;
    checkSender(turn, ctx.auth);
    if (
      turn.state !== "queued" ||
      (await activeTurn(ctx.db, turn.threadId)) ||
      (await firstQueued(ctx.db, turn.threadId))?._id !== turnId
    )
      return null;
    await settleQueuedFailure(ctx, turn, error);
    return null;
  },
});

async function settleQueuedFailure(ctx: MutationContext<Model>, turn: Turn, cause: string) {
  const error = boundedError(cause);
  await ctx
    .use(chat)
    .deliverMessage({ messageId: turn.messageId as ArgsOf<typeof chat.writeReply>["messageId"], error });
  const now = Date.now();
  await ctx.db.patch(turn._id, { state: "failed", error, startedAt: now, finishedAt: now });
  await taskEnded(ctx.db, turn, "failed", error);
}

const activeTurn = activeTurnOf;

function firstQueued(db: DatabaseReader<Model>, threadId: string) {
  return db
    .query("turns")
    .withIndex("by_threadId_state_startedAt", (q) => q.eq("threadId", threadId).eq("state", "queued"))
    .first();
}

/** Reads only the steer text belonging to this reply, independently of streamed output. */
export const replySteers = query({
  args: { replyId: v.string() },
  handler: async ({ db }, { replyId }) => {
    const turn = await db
      .query("turns")
      .withIndex("by_replyId", (q) => q.eq("replyId", replyId))
      .first();
    if (!turn) return [];
    const steers = turn.steers ?? [];
    return turn.pendingSteer === undefined ? steers : [...steers, turn.pendingSteer];
  },
});

/** Only steered replies subscribe to their closed messages. Never include these in the thread list. */
export const exchanges = query({
  args: { turnId: v.id("turns") },
  handler: async (ctx, { turnId }) => (await visibleTurn(ctx, turnId))?.exchanges ?? [],
});

/** Records a follow-up inside the turn before handing it to the registered agent handler. */
export const steer = mutation({
  args: {
    turnId: v.id("turns"),
    text: v.string(),
    delivery: v.optional(v.union(v.literal("pending"), v.literal("delivered"), v.literal("failed"))),
  },
  handler: async (ctx, { turnId, text, delivery }) => {
    const turn = await sendersRunningTurn(ctx, turnId);
    if (delivery === "delivered" || delivery === "failed") {
      if (turn.pendingSteer === text)
        await update(ctx.db, turn, {
          pendingSteer: undefined,
          pendingSteerOffset: undefined,
          ...settleExchange(turn, delivery === "delivered"),
        });
      return null;
    }
    if (turn.stoppingAt !== undefined) throw new Error("This turn is stopping");
    if (turn.pendingSteer !== undefined) throw new Error("The turn is already receiving a steer");
    const previous = turn.exchanges ?? [];
    const closed = previous.map((entry) => entry.assistant).join("");
    const assistant = (turn.text ?? "").slice(closed.length);
    await update(ctx.db, turn, {
      exchanges: [
        ...previous,
        { assistant, user: text, createdAt: Date.now(), mark: await markWork(ctx.db, turn) },
      ],
      // The live head starts over below the steer, not with what the agent did above it.
      lastOutput: undefined,
      ...(delivery === "pending" ? { pendingSteer: text } : { steers: [...(turn.steers ?? []), text] }),
    });
    return null;
  },
});

/** A refused or interrupted handoff leaves the assistant's open message intact. */
function settleExchange(turn: Turn, accepted: boolean) {
  if (turn.pendingSteer === undefined) return {};
  if (accepted) return { steers: [...(turn.steers ?? []), turn.pendingSteer] };
  return turn.exchanges ? { exchanges: turn.exchanges.slice(0, -1) } : {};
}

/**
 * The questions waiting for the caller: turns they sent from this device that
 * wait on Ask first. The composer's card shows the one for its thread. Nobody
 * else sees them, because only the sender's device can answer.
 */
export const questions = query({
  args: {},
  handler: async ({ db, auth }) =>
    (
      await db
        .query("turns")
        .withIndex("by_state", (q) => q.eq("state", "waiting"))
        .collect()
    ).flatMap((turn) =>
      turn.question && turn.sender.id === auth.user.id && turn.sender.device === auth.device.id
        ? [{ ...turn.question, turnId: turn._id, threadId: turn.threadId, agent: turn.agent.name }]
        : [],
    ),
});

/**
 * The agent asks: the turn waits for the sender's answer, with no time limit.
 * Called by the sender’s Runner (`run.ask`), never on Full access, with a
 * token that Runner keeps to itself for `turns:answer`.
 */
export const ask = mutation({
  args: { turnId: v.id("turns"), question, token: v.string() },
  handler: async (ctx, { turnId, question, token }) => {
    const turn = await sendersRunningTurn(ctx, turnId);
    if (turn.access === "full") throw new Error("A turn on Full access never asks");
    if (turn.state !== "running") throw new Error("This turn already waits for an answer");
    await ctx.db.patch(turnId, { state: "waiting", question, questionToken: token });
    return null;
  },
});

/**
 * Clears the waiting question and lets the turn run on; the answer itself goes
 * from the Runner to the agent and is not stored. Only the Runner that
 * asked can call it: it checks the caller is the sender on the device that
 * runs the turn and holds the question's token, so neither another member nor
 * another window of the same device can let a turn run on while its agent
 * still waits.
 */
export const answer = mutation({
  args: { turnId: v.id("turns"), questionId: v.string(), token: v.string() },
  handler: async (ctx, { turnId, questionId, token }) => {
    const turn = await sendersRunningTurn(ctx, turnId);
    if (turn.state !== "waiting" || turn.question?.id !== questionId)
      throw new Error("That question has already been answered");
    if (turn.questionToken !== token) throw new Error("Only the app that asked can answer this question");
    await ctx.db.replace(turnId, { ...fields(turn), state: "running" });
    return null;
  },
});

/** The receiving mutation has no direct client entry point. Never let a
 * different sender, device, row or ended attempt replace this turn's reply. */
export async function acceptReport(ctx: MutationContext<Model>, row: Output) {
  const turn = await sendersRunningTurn(ctx, row.turnId);
  if (turn.stoppingAt !== undefined || !(await canSee(ctx, turn.threadId)))
    throw new Error("Cannot publish to a stopped or unavailable turn");
  const bound = "delta" in row ? turn.outputId : turn.progressId;
  const last = "delta" in row ? turn.outputVersion : turn.progressVersion;
  if (last === undefined || row.version !== last + 1 || (bound && row._id !== bound))
    throw new Error("This report does not belong to the current writer");
  if ("delta" in row) {
    // Active text is read from turns:output. Updating the Chat message here
    // would invalidate the entire transcript on every keystroke.
    await update(ctx.db, turn, {
      outputId: row._id, outputVersion: row.version, text: append(turn.text ?? "", row.delta, TEXT_BYTES),
      ...thinkingTime(turn, Date.now(), { text: row.delta }),
    });
  } else {
    await update(ctx.db, turn, {
      progressId: row._id, progressVersion: row.version,
      ...await progressPatch(ctx.db, turn, row),
    });
  }
}

/** Older clients can still complete turns started on the original protocol.
 * A published turn has exactly one write path, even on the sender's device. */
export const write = mutation({
  args: { turnId: v.id("turns"), text: v.optional(v.string()), ...progressFields },
  handler: async (ctx, { turnId, text, ...reports }) => {
    const turn = await sendersRunningTurn(ctx, turnId);
    if (turn.outputVersion !== undefined) throw new Error("This turn uses Runner publication");
    const patch = await progressPatch(ctx.db, turn, { text, ...reports });
    if (text !== undefined) {
      patch.text = append(turn.text ?? "", text, TEXT_BYTES);
      await ctx.use(chat).writeReply({
        messageId: turn.replyId as string as ArgsOf<typeof chat.writeReply>["messageId"],
        token: turn.replyToken,
        text: patch.text,
      });
    }
    if (Object.keys(patch).length > 0) await update(ctx.db, turn, patch);
    return null;
  },
});

async function progressPatch(
  db: DatabaseWriter<Model>,
  turn: Turn,
  { text, thinking, tasks, plan, usage, steps }: ObjectValue<typeof progressFields> & { text?: string },
) {
  const patch: Partial<Turn> = thinkingTime(turn, Date.now(), { thinking, text, steps });
  if (thinking !== undefined) patch.thinking = append(turn.thinking ?? "", thinking, TEXT_BYTES);
  if (tasks !== undefined)
    patch.tasks = tasks.slice(0, TASKS_MAX).map((item) => ({ text: line(item.text), state: item.state }));
  if (plan !== undefined) patch.plan = append("", plan, PLAN_BYTES);
  if (usage !== undefined) patch.usage = usage;
  if (steps?.length) {
    for (const step of steps) await putStep(db, turn._id, step);
    Object.assign(patch, await summary(db, turn._id));
  }
  return patch;
}

/** Records the first Stop request. Repeat requests must not push back Force stop. */
export const requestStop = mutation({
  args: { turnId: v.id("turns") },
  handler: async (ctx, { turnId }) => {
    const turn = await sendersRunningTurn(ctx, turnId);
    await markStop(ctx, turn);
    return null;
  },
});

/** Anyone who can see the thread may stop its active turn. */
export const stop = mutation({
  args: { turnId: v.id("turns") },
  handler: async (ctx, { turnId }) => {
    const turn = await visibleTurn(ctx, turnId);
    if (!turn) throw new Error("Turn is not visible");
    if (!isActive(turn)) throw new Error("This turn has ended");
    await markStop(ctx, turn);
    return null;
  },
});

async function markStop(ctx: MutationContext<Model>, turn: Turn) {
  const { id, name } = ctx.auth.user;
  await markTurnStop(ctx, turn, { id, name });
  await stopParentTasks(ctx, turn, "stopped", { id, name });
}

/** The sender's Runner checks for a stop requested from another window or device. */
export const stopRequested = query({
  args: { turnId: v.id("turns") },
  handler: async ({ db, auth }, { turnId }) => {
    const turn = await db.get(turnId);
    return !!turn && isSendersDevice(turn, auth) && isActive(turn) && turn.stoppingAt !== undefined;
  },
});

/** Both the window and the local stop control use the server's clock for this deadline. */
export const forceStopDelay = query({
  args: { turnId: v.id("turns") },
  handler: async (ctx, { turnId }) => {
    const turn = await sendersRunningTurn(ctx, turnId);
    return turn.stoppingAt === undefined ? null : Math.max(0, turn.stoppingAt + FORCE_STOP_MS - Date.now());
  },
});

/**
 * Ends the turn: chat's reply is frozen with the text stored so far (marked
 * when stopped or failed), steps still running end with the turn (at
 * `finishedAt`, the sender's clock, like every step time), and the thread is
 * free again. It carries no report, so its size never refuses it. A turn
 * asked to stop ends as stopped.
 */
export const finish = mutation({
  args: {
    turnId: v.id("turns"),
    state: v.union(v.literal("done"), v.literal("failed"), v.literal("stopped"), v.literal("interrupted")),
    error: v.optional(v.string()),
    sessionId: v.optional(v.string()),
    sessionHome: v.optional(v.string()),
    acknowledgedSteer: v.optional(v.string()),
    taskPaths: v.optional(v.array(v.string())),
    finishedAt: v.number(),
  },
  handler: async (ctx, { turnId, state, error, sessionId, sessionHome, acknowledgedSteer, finishedAt, taskPaths }) => {
    const turn = await sendersRunningTurn(ctx, turnId);
    if (turn.stoppingAt !== undefined) state = "stopped";
    const reason = error === undefined ? undefined : boundedError(error);
    await ctx.use(chat).writeReply({
      messageId: turn.replyId as string as ArgsOf<typeof chat.writeReply>["messageId"],
      token: turn.replyToken,
      text: turn.text ?? "",
      done: true,
      ...(state === "stopped"
        ? { outcome: "cancelled" as const, ...(turn.stoppedBy && { error: `by ${turn.stoppedBy.name}` }) }
        : {}),
      ...(state === "interrupted"
        ? { outcome: "interrupted" as const, error: reason ?? "The turn was interrupted." }
        : {}),
      ...(state === "failed"
        ? { outcome: "error" as const, ...(reason === undefined ? {} : { error: reason }) }
        : {}),
    });
    const steps = await ctx.db
      .query("steps")
      .withIndex("by_turnId_n", (q) => q.eq("turnId", turnId))
      .collect();
    // A step the agent never closed ends with its turn; a stopped one did not fail.
    for (const step of steps)
      if (step.state === "running")
        await ctx.db.patch(step._id, {
          state: state === "failed" || state === "interrupted" ? "failed" : "done",
          finishedAt,
        });
    await update(ctx.db, turn, {
      question: undefined,
      questionToken: undefined,
      pendingSteer: undefined,
      pendingSteerOffset: undefined,
      ...settleExchange(turn, acknowledgedSteer === turn.pendingSteer),
      state,
      current: undefined,
      finishedAt: Date.now(),
      ...((state === "failed" || state === "interrupted") && reason !== undefined ? { error: reason } : {}),
      ...(sessionId === undefined || turn.outputVersion !== undefined
        ? {}
        : { sessionId: line(sessionId), ...(sessionHome && { sessionHome: line(sessionHome) }) }),
    });
    await stopParentTasks(ctx, turn, state);
    await taskEnded(ctx.db, turn, state, reason, taskPaths);
    return state;
  },
});

/** Writes `changes` over the turn; a field set to undefined is removed (patch cannot remove one). */
async function update(db: DatabaseWriter<Model>, turn: Turn, changes: Partial<Turn>) {
  const { _id, _creationTime: _created, ...fields } = { ...turn, ...changes };
  for (const [key, value] of Object.entries(changes))
    if (value === undefined) delete (fields as Record<string, unknown>)[key];
  await db.replace(_id, fields);
}

/** The running or waiting turn, if the caller is its sender on the device that runs it. */
async function sendersRunningTurn(
  { db, auth }: { db: DatabaseReader<Model>; auth: AuthContext },
  turnId: Id<"turns">,
) {
  const turn = await db.get(turnId);
  if (!turn) throw new Error("Turn no longer exists");
  checkSender(turn, auth);
  if (!turn.replyId || !turn.replyToken || !ACTIVE.some((state) => state === turn.state))
    throw new Error("This turn has ended");
  return {
    ...turn,
    replyId: turn.replyId as ArgsOf<typeof chat.writeReply>["messageId"],
    replyToken: turn.replyToken,
  };
}

function checkSender(turn: Turn, auth: AuthContext) {
  if (isSendersDevice(turn, auth)) return;
  if (turn.sender.id !== auth.user.id) throw new Error("Only the sender of a turn can write to it");
  throw new Error("This turn runs on another of your devices; only that device can write to it");
}

/** A turn's own fields without its system fields and its question: what `replace` writes back. */
function fields({ _id, _creationTime, question: _answered, questionToken: _token, ...rest }: Turn) {
  return rest;
}
