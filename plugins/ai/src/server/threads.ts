import { v } from "@tokamaq/sdk";
import { isSendersDevice } from "../shared/turn-shared";
import { activeTurnOf, lastEndedTurnOf, query, type Turn } from "./_functions";

/** Enough for any list a window draws; one query serves the whole list. */
const MAX_THREADS = 500;
/** Helper rows shown under one working thread: the latest ones. */
const MAX_HELPERS = 5;

/** What a running turn is doing, as a word a list can put into its own sentence. */
function activityOf(turn: Turn) {
  if (turn.stoppingAt !== undefined) return "stopping" as const;
  if (turn.current?.type === "helper") return "helper" as const;
  if (turn.current) return turn.current.kind ?? ("other" as const);
  return turn.lastOutput;
}

/**
 * What chat's thread list shows for each of `threadIds` (Paper "Threads · C"):
 * the state of the turn that holds the thread, else of the last turn that
 * ran, with the agent and the model's name. A working (running or waiting)
 * thread also lists its turn's latest helper agents. A thread with no turn
 * yet, or only queued ones, is left out. The window maps states to icons.
 *
 * A working thread also says when its turn started and what it is doing. Only
 * the device that sent the turn can answer its question, so only it gets one.
 */
export const statuses = query({
  args: { threadIds: v.array(v.string()) },
  handler: async ({ db, auth }, { threadIds }) => {
    if (threadIds.length > MAX_THREADS) throw new Error(`At most ${MAX_THREADS} threads at once`);
    const rows = [];
    for (const threadId of new Set(threadIds)) {
      const task = await db.query("tasks").withIndex("by_child", (q) => q.eq("childThreadId", threadId)).first();
      const active = await activeTurnOf(db, threadId);
      const turn = active ?? (await lastEndedTurnOf(db, threadId));
      if (!turn) {
        if (task) {
          rows.push({
            threadId,
            state: "queued" as const,
            agent: task.agent,
            model: task.model ?? "",
            helpers: [],
            delegated: true,
          });
        }
        continue;
      }
      const helpers = active
        ? (
            await db
              .query("steps")
              .withIndex("by_turnId_type_n", (q) => q.eq("turnId", active._id).eq("type", "helper"))
              .order("desc")
              .take(MAX_HELPERS)
          )
            .reverse()
            .map(({ _id, name, title, state }) => ({ id: _id, name: name ?? "Helper", title, state }))
        : [];
      // Absent until the agent reports something; a value of undefined cannot be sent.
      const activity = active?.state === "running" ? activityOf(active) : undefined;
      rows.push({
        threadId,
        state: turn.state,
        agent: turn.agent,
        model: turn.modelName ?? turn.model,
        helpers,
        ...(active && { startedAt: active.startedAt }),
        ...(activity && { activity }),
        ...(active?.state === "waiting" && active.question && isSendersDevice(active, auth) && {
          question: { action: active.question.action, subject: active.question.subject },
        }),
        ...(task ? { delegated: true } : {}),
      });
    }
    return rows;
  },
});
