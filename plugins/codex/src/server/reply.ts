import type { Run, TurnResult } from "plugin:ai/contracts";
import { approvals } from "./approvals";
import { turnHelpers } from "./helpers";
import { turnReports } from "./reports";
import { isRecord, type AppServer, type Event } from "./rpc";

export type Turn = { id: string; status: string; error?: { message?: string } | null };

export function decodeTurn(
  app: Pick<AppServer, "answer" | "call" | "reject">,
  run: Run, sessionId: string, turnId: string, resumed: boolean, onComplete: () => void,
) {
  const reports = turnReports(run, resumed);
  const helpers = turnHelpers(app, sessionId, (helper) => run.helper(helper));
  const permission = approvals(app, run);
  let finish!: (turn: Turn) => void;
  const completed = new Promise<Turn>((resolve) => (finish = resolve));
  let finished = false;
  let error: string | undefined;
  function dispatch({ id, method, params }: Event) {
    const ownThread = params.threadId === sessionId;
    const ownTurn = ownThread && (params.turnId === undefined || params.turnId === turnId);
    const helper =
      typeof params.threadId === "string" && helpers.has(params.threadId) ? params.threadId : undefined;
    if (id !== undefined) {
      if ((ownTurn || helper) && !finished) permission.request(id, method, params);
      else app.reject(id, "No matching Tokamaq turn");
      return;
    }
    if (finished) return;
    if (method === "thread/started" && isRecord(params.thread)) helpers.thread(params.thread);
    if ((ownTurn || helper) && method === "serverRequest/resolved") permission.resolved(params.requestId);
    // The parent's helper item is its report. Do not stream the child thread's own work into this reply.
    if (helper) helpers.childEvent(helper, method, params);
    if (!ownThread) return;
    if (!ownTurn) {
      if (method === "thread/tokenUsage/updated") reports.previousUsage(params);
      return;
    }
    if ((method === "item/started" || method === "item/completed") && isRecord(params.item))
      helpers.parentItem(params.item);
    if (method === "error" && params.willRetry === false && isRecord(params.error))
      error = typeof params.error.message === "string" ? params.error.message : error;
    if (method === "turn/completed" && isRecord(params.turn) && params.turn.id === turnId) {
      finished = true;
      onComplete();
      permission.close();
      finish(params.turn as Turn);
      return;
    }
    reports.report(method, params);
  }
  return {
    dispatch,
    completed,
    permissionFailed: permission.failed,
    close(result?: Turn) {
      permission.close();
      return helpers.finish(result?.status === "completed" ? "done" : "failed");
    },
    result(result: Turn, stopped: boolean): TurnResult {
      if (result.status === "interrupted" && (stopped || permission.cancelled()))
        return { sessionId, stopped: true };
      if (result.status !== "completed")
        throw new Error(result.error?.message ?? error ?? `Codex turn ${result.status}`);
      return { sessionId };
    },
  };
}
