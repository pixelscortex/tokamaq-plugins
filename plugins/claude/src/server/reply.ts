import type { Run, TurnResult } from "plugin:ai/contracts";
import type { ReplyEvents } from "./events";
import type { Permissions } from "./permissions";
import type { Frame } from "./wire";

export class MissingSession extends Error {}

export class ReplySession {
  constructor(private readonly run: Pick<Run, "sessionChanged">, public id?: string) {}

  observe(frame: Frame) {
    if (frame.session_id && frame.session_id !== this.id) {
      this.id = frame.session_id;
      this.run.sessionChanged(this.id);
    }
  }
}

function resultError(message: Frame) {
  return (
    message.errors?.find((error) => !error.startsWith("[ede_diagnostic]")) ??
    (message.result || "Claude did not finish its reply.")
  );
}

function isInterrupted(message: Frame) {
  return message.terminal_reason === "aborted_streaming" || message.terminal_reason === "aborted_tools";
}

export function replyDisposition(frame: Frame, {
  resume, ready, stopping, cancelRequested, steerInterrupt, pending,
}: { resume?: string; ready: boolean; stopping: boolean; cancelRequested: boolean; steerInterrupt: boolean; pending: boolean }) {
  if (
    resume &&
    !ready &&
    frame.is_error &&
    frame.errors?.includes(`No conversation found with session ID: ${resume}`)
  ) {
    throw new MissingSession();
  }
  // A Cancel answer requests an interruption; Claude can still continue to reply.
  const interrupted = isInterrupted(frame);
  const stopped = stopping || (cancelRequested && interrupted);
  // The old reply may have finished before the interrupt arrived. In that
  // case its success still counts, and the pending echo holds the turn open.
  const steered = steerInterrupt && interrupted && !stopped;
  const final = stopped || (!steered && (!!frame.is_error || !pending));
  const interruption = stopped ? "stop" : steered ? "steer" : undefined;
  return { interruption, final } as const;
}

export function replyResult(
  frame: Frame, sessionId: string | undefined, interruption: "stop" | "steer" | undefined, final: boolean,
): TurnResult | undefined {
  if (!final) return;
  const stopped = interruption === "stop";
  if (frame.is_error && !stopped) throw new Error(resultError(frame));
  if (!sessionId) throw new Error("Claude finished without a session ID.");
  return { sessionId, ...(stopped && { stopped: true }) };
}

export function reportFrame(
  frame: Frame, reports: ReplyEvents, permissions: Permissions, steerInterrupt: boolean,
) {
  if (frame.type === "control_request" && frame.request?.tool_name === "ExitPlanMode") {
    reports.plan(frame.request.input?.plan);
  }
  permissions.frame(frame);
  reports.frame(frame, steerInterrupt);
}
