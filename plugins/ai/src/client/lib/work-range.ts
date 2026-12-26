import type { Turn } from "./replies";

type Mark = Omit<NonNullable<Turn["since"]>, "at" | "hasThinking">;

/** The part of a turn's work one assistant message did: from the steer before it to the steer after it. */
export interface WorkRange {
  readonly from?: Mark;
  /** Absent for the open message, whose work still grows. */
  readonly to?: Mark;
  readonly startedAt?: number;
  readonly finishedAt?: number;
}

/** The open message's range: everything since the last steer, or the whole turn without one. */
export function openRange(turn: Turn): WorkRange {
  return turn.since ? { from: turn.since, startedAt: turn.since.at } : {};
}

/** The turn as if it had done only the work in `range`, so the same parts draw a message or a whole reply. */
export function workIn(turn: Turn, range: WorkRange): Turn {
  const { from, to } = range;
  if (!from && !to) return turn;
  const startedAt = range.startedAt ?? turn.startedAt;
  const finishedAt = range.finishedAt ?? turn.finishedAt;
  const inside = (n: number | undefined) => n === undefined ? !to : n >= (from?.steps ?? 0) && (!to || n < to.steps);
  return {
    ...turn,
    startedAt,
    finishedAt,
    actions: (to?.actions ?? turn.actions ?? 0) - (from?.actions ?? 0),
    hasThinking: to ? to.thinking > (from?.thinking ?? 0) : (turn.since?.hasThinking ?? turn.hasThinking),
    thinkingMs: (to?.thinkingMs ?? turn.thinkingMs ?? 0) - (from?.thinkingMs ?? 0),
    helpers: turn.helpers.filter((helper) => inside(helper.n)),
    delegated: turn.delegated.filter(
      (task) => (!from || task.createdAt >= startedAt) && (!to || task.createdAt < finishedAt!),
    ),
    current: turn.current && inside(turn.current.n) ? turn.current : undefined,
  };
}
