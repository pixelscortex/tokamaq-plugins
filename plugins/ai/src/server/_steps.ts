import type { DatabaseReader, DatabaseWriter, Id, Infer } from "@tokamaq/sdk";
import type { Model, Turn } from "./_functions";
import { append, line, TEXT_BYTES } from "./limits";
import type { stepReport, workMark } from "./schema";

/** A turn's step rows, written by `turns:write` as the agent reports them. */

/** Adds a step at the end of the turn, or replaces the step with the same key. */
export async function putStep(
  db: DatabaseWriter<Model>,
  turnId: Id<"turns">,
  report: Infer<typeof stepReport>,
) {
  const step = {
    ...report,
    title: line(report.title),
    ...(report.detail !== undefined && { detail: line(report.detail) }),
    ...(report.text !== undefined && { text: append("", report.text, TEXT_BYTES) }),
  };
  const known = await db
    .query("steps")
    .withIndex("by_turnId_key", (q) => q.eq("turnId", turnId).eq("key", step.key))
    .first();
  if (known) {
    // Replace, not patch: a field the latest report leaves out (a cleared detail) goes away too.
    await db.replace(known._id, { ...step, turnId, n: known.n });
    return;
  }
  const last = await db
    .query("steps")
    .withIndex("by_turnId_n", (q) => q.eq("turnId", turnId))
    .order("desc")
    .first();
  await db.insert("steps", { ...step, turnId, n: last ? last.n + 1 : 0 });
}

/** Where the turn's work stands now, for a steer that closes the assistant's message here. */
export async function markWork(db: DatabaseReader<Model>, turn: Turn): Promise<Infer<typeof workMark>> {
  const last = await db
    .query("steps")
    .withIndex("by_turnId_n", (q) => q.eq("turnId", turn._id))
    .order("desc")
    .first();
  return {
    steps: last ? last.n + 1 : 0,
    actions: turn.actions ?? 0,
    thinking: turn.thinking?.length ?? 0,
    thinkingMs: turn.thinkingMs ?? 0,
  };
}

/** The closed actions line's facts, kept on the turn: how many tool steps, and the latest one still running. */
export async function summary(
  db: DatabaseReader<Model>,
  turnId: Id<"turns">,
): Promise<Pick<Turn, "actions" | "current">> {
  const all = await db
    .query("steps")
    .withIndex("by_turnId_n", (q) => q.eq("turnId", turnId))
    .collect();
  const running = [...all].reverse().find((step) => step.state === "running");
  return {
    actions: all.filter((step) => step.type === "tool").length,
    current: running && {
      type: running.type,
      ...(running.kind !== undefined && { kind: running.kind }),
      ...(running.name !== undefined && { name: running.name }),
      title: running.title,
      ...(running.kind === "command" && running.detail !== undefined && { detail: running.detail }),
      startedAt: running.startedAt,
      n: running.n,
    },
  };
}

/**
 * A thinking stretch counts until the next report of any kind, but no more
 * than this per report: a quiet agent is not thinking forever.
 */
const THINKING_GAP_MS = 5_000;

/**
 * How long the agent has thought and what it reported last, from one write's
 * reports. A stretch runs from one thinking report to the next report; reply
 * text or a step ends it, so time spent running tools is never counted as
 * thought. Fields that would not change are left out of the patch.
 */
export function thinkingTime(
  turn: Pick<Turn, "thinkingMs" | "thinkingAt" | "lastOutput">,
  now: number,
  reported: { thinking?: string; text?: string; steps?: readonly unknown[] },
): Partial<Pick<Turn, "thinkingMs" | "thinkingAt" | "lastOutput">> {
  const patch: Partial<Pick<Turn, "thinkingMs" | "thinkingAt" | "lastOutput">> = {};
  if (turn.thinkingAt !== undefined)
    patch.thinkingMs = (turn.thinkingMs ?? 0) + Math.min(Math.max(0, now - turn.thinkingAt), THINKING_GAP_MS);
  const thinking = reported.thinking !== undefined && reported.thinking !== "";
  const ended = reported.text !== undefined || (reported.steps?.length ?? 0) > 0;
  if (thinking && !ended) patch.thinkingAt = now;
  else if (turn.thinkingAt !== undefined && (thinking || ended)) patch.thinkingAt = undefined;
  if (reported.text !== undefined && reported.text !== "") patch.lastOutput = "text";
  else if (thinking) patch.lastOutput = "thinking";
  if (!thinking && !ended) {
    // A usage-only report neither starts nor ends a stretch.
    delete patch.thinkingMs;
    delete patch.thinkingAt;
  }
  return patch;
}
