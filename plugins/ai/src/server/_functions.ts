import { createServer, type AuthContext, type DatabaseReader, type Doc, type Infer, type ModelForPlacement } from "@tokamaq/sdk";
import { ACTIVE, ENDED, isSendersDevice } from "../shared/turn-shared";
import schema, { type workMark } from "./schema";

export const { query, mutation, internalQuery, internalMutation } = createServer(schema);
export type Model = ModelForPlacement<typeof schema, "server">;
type RunnerModel = ModelForPlacement<typeof schema, "runner">;
export type Output = Doc<RunnerModel, "output"> | Doc<RunnerModel, "progress">;
export type Turn = Doc<Model, "turns">;
/**
 * A turn as windows and local code see it: without chat's reply capability or
 * the question's token, and without its long texts (the reply is chat's
 * message; thinking is read when opened).
 */
export type TurnView = Omit<
  Turn,
  "exchanges" | "replyToken" | "questionToken" | "mcpTicketHash" | "text" | "thinking" | "thinkingAt" | "sessionHome"
  | "outputId" | "outputVersion" | "progressId" | "progressVersion"
> & {
  segmented?: boolean;
  /** Where the last steer closed the reply's work; what follows belongs to the open message. */
  since?: Infer<typeof workMark> & { at: number; hasThinking: boolean };
  hasThinking: boolean;
};

export { ACTIVE, ENDED };

export function isActive(turn: Pick<Turn, "state">): boolean {
  return ACTIVE.some((state) => state === turn.state);
}

/** The turn that holds `threadId` (running or waiting), if any: one read per state through the index. */
export async function activeTurnOf(db: DatabaseReader<Model>, threadId: string): Promise<Turn | null> {
  for (const state of ACTIVE) {
    const turn = await db
      .query("turns")
      .withIndex("by_threadId_state", (q) => q.eq("threadId", threadId).eq("state", state))
      .first();
    if (turn) return turn;
  }
  return null;
}

/**
 * The last turn of `threadId` that ran and ended: the one that began last,
 * since one writer means it also ended last. One read per ended state.
 */
export async function lastEndedTurnOf(db: DatabaseReader<Model>, threadId: string): Promise<Turn | null> {
  let last: Turn | null = null;
  for (const state of ENDED) {
    const turn = await db
      .query("turns")
      .withIndex("by_threadId_state_startedAt", (q) => q.eq("threadId", threadId).eq("state", state))
      .order("desc")
      .first();
    if (turn && (!last || turn.startedAt > last.startedAt)) last = turn;
  }
  return last;
}

/**
 * When `threadId` last became free, 0 if no turn of it ended. Not the end of
 * `lastEndedTurnOf`: a queued message that never ran can end after it.
 */
export async function lastEndOf(db: DatabaseReader<Model>, threadId: string): Promise<number> {
  let last = 0;
  for (const state of ENDED) {
    const turn = await db
      .query("turns")
      .withIndex("by_threadId_state_finishedAt", (q) => q.eq("threadId", threadId).eq("state", state))
      .order("desc")
      .first();
    last = Math.max(last, turn?.finishedAt ?? 0);
  }
  return last;
}

export function view({
  replyToken: _reply,
  questionToken: _question,
  mcpTicketHash: _mcpTicket,
  question,
  sessionId,
  text: _text,
  exchanges,
  thinking,
  thinkingAt: _thinkingAt,
  sessionHome: _sessionHome,
  outputId: _outputId,
  outputVersion: _outputVersion,
  progressId: _progressId,
  progressVersion: _progressVersion,
  ...turn
}: Turn, auth: AuthContext): TurnView {
  const sender = isSendersDevice(turn, auth);
  const last = exchanges?.at(-1);
  return {
    ...turn, ...(exchanges?.length && { segmented: true }), hasThinking: Boolean(thinking),
    ...(last?.mark && {
      since: { ...last.mark, at: last.createdAt, hasThinking: (thinking?.length ?? 0) > last.mark.thinking },
    }),
    ...(sender && question && { question }),
    ...(sender && sessionId && { sessionId }),
  };
}
