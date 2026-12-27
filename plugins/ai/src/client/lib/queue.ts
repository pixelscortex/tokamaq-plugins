import { isFailure, type Id, type TokamaqClient } from "@tokamaq/sdk";
import type { TurnView } from "../../server/_functions";
import { runWindowTurn } from "./turn-controls";
import { RUNNER_WAIT_MS } from "../../shared/turn-timing";
import { errorText, hookRunnerUpdate } from "../../shared/turn-shared";
import { api, notice, reasonLine } from "./agents";
import { onCallerAction } from "./window-actions";

/** Watch across threads: the first snapshot after reloading can pick up a ready queue too. */
export function watchQueue(client: TokamaqClient): () => void {
  let closed = false;
  let heads: TurnView[] = [];
  let retryGeneration = 0;
  const launching = new Set<string>();
  const waitingForRunner = new Set<Id<"turns">>();
  const attempted = new Set<Id<"turns">>();
  /** When the Runner first refused a head, and the timer of its last try. */
  const refused = new Map<Id<"turns">, { at: number; timer: ReturnType<typeof setTimeout> }>();

  function forget(id: Id<"turns">) {
    clearTimeout(refused.get(id)?.timer);
    refused.delete(id);
  }

  /** The Runner can't take this head now: retry when it answers again, and once more at the limit. */
  async function waitForRunner(head: TurnView, reason: string, launchedAt: number) {
    if (closed) return;
    const first = refused.get(head._id);
    if (first && Date.now() - first.at >= RUNNER_WAIT_MS) return settle(client, head, reason);
    if (!first) {
      const timer = setTimeout(() => {
        waitingForRunner.delete(head._id);
        launchReady();
      }, RUNNER_WAIT_MS);
      refused.set(head._id, { at: Date.now(), timer });
    }
    attempted.delete(head._id);
    if (launchedAt === retryGeneration) waitingForRunner.add(head._id);
  }

  function launchReady() {
    if (closed) return;
    for (const head of heads) {
      if (attempted.has(head._id) || waitingForRunner.has(head._id) || launching.has(head.threadId)) continue;
      attempted.add(head._id);
      launching.add(head.threadId);
      const launchedAt = retryGeneration;
      void launchQueued(client, head, () => closed)
        .then((unavailable) => (unavailable === undefined ? undefined : waitForRunner(head, unavailable, launchedAt)))
        .catch(async (cause: unknown) => {
          if (closed) return;
          const reason = hookRunnerUpdate(cause) ?? `The queue could not run: ${errorText(cause)}`;
          notice.set(reason);
          await settle(client, head, reason);
        })
        .finally(() => {
          launching.delete(head.threadId);
          launchReady();
        });
    }
  }

  function retryReady() {
    retryGeneration++;
    waitingForRunner.clear();
    launchReady();
  }

  const unsubscribeRecovery = onCallerAction(client, retryReady);
  const unlisten = client.subscribe(api.turns.ready, {}, (event) => {
    if ("error" in event) {
      notice.set(`The queue could not run: ${errorText(event.error)}`);
      return;
    }
    heads = event.value;
    for (const id of attempted) if (!heads.some((head) => head._id === id)) attempted.delete(id);
    for (const id of refused.keys()) if (!heads.some((head) => head._id === id)) forget(id);
    retryReady();
  });
  return () => {
    closed = true;
    for (const id of refused.keys()) forget(id);
    unlisten();
    unsubscribeRecovery();
  };
}

/** Resolves the reason when this window's Runner can't take the head now. */
async function launchQueued(client: TokamaqClient, head: TurnView, isClosed: () => boolean) {
  const threadId = head.threadId as Id<"threads">;
  if (isClosed()) return;
  const result = await runWindowTurn(client, {
    threadId,
    messageId: head.messageId,
    agentId: head.agent.id,
  });
  if (result === undefined) return;
  if (isFailure(result)) {
    // Busy: another turn holds the thread; this head starts when it ends.
    if (result.kind === "noMachine" || result.kind === "runnerCapabilityUnavailable") {
      const reason = reasonLine(result.kind, head.agent.name);
      notice.set(reason);
      return reason;
    } else if (result.kind !== "Busy") {
      const detail = result.data && ("message" in result.data ? result.data.message :
        "updateRequired" in result.data ? result.data.updateRequired : undefined);
      await settle(client, head, reasonLine(result.kind, head.agent.name, detail ?? undefined));
    }
  } else if (!isClosed() && "ended" in result && result.ended) {
    notice.set(result.ended);
  } else if (!isClosed() && "hookNotice" in result && result.hookNotice) {
    notice.set(result.hookNotice);
  }
}

/**
 * A head this window cannot start would block its thread until the server
 * settles it as "Tokamaq was closed": settle it now, with the real reason.
 * Does nothing once the head has begun or left the front of its queue.
 */
async function settle(client: TokamaqClient, head: TurnView, error: string) {
  await client.mutation(api.turns.failQueued, { turnId: head._id, error }).catch(() => {});
}
