import { isFailure, type Id, type TokamaqClient } from "@tokamaq/sdk";
import { resolveFolder } from "plugin:chat/client";
import type { TurnView } from "../../server/_functions";
import { runWindowTurn } from "./turn-controls";
import { errorText, hookRunnerUpdate } from "../../shared/turn-shared";
import { api, notice, reasonLine } from "./agents";
import { onCallerAction, windowAction } from "./window-actions";

/** Watch across threads: the first snapshot after reloading can pick up a ready queue too. */
export function watchQueue(client: TokamaqClient): () => void {
  let closed = false;
  let heads: TurnView[] = [];
  let retryGeneration = 0;
  const launching = new Set<string>();
  const waitingForRunner = new Set<Id<"turns">>();
  const attempted = new Set<Id<"turns">>();

  function launchReady() {
    if (closed) return;
    for (const head of heads) {
      if (attempted.has(head._id) || waitingForRunner.has(head._id) || launching.has(head.threadId)) continue;
      attempted.add(head._id);
      launching.add(head.threadId);
      const launchedAt = retryGeneration;
      void launchQueued(client, head, () => closed)
        .then((outcome) => {
          if (outcome === "noMachine") {
            attempted.delete(head._id);
            if (launchedAt === retryGeneration) waitingForRunner.add(head._id);
          }
        })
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
    retryReady();
  });
  return () => {
    closed = true;
    unlisten();
    unsubscribeRecovery();
  };
}

async function launchQueued(client: TokamaqClient, head: TurnView, isClosed: () => boolean) {
  const threadId = head.threadId as Id<"threads">;
  const folder = await resolveFolder(client, threadId);
  if (isClosed()) return;
  if (folder === undefined) {
    // Without a Runner this window cannot resolve device folders; leave the head for a window that can.
    const working = await windowAction(client, api.working.list, {});
    if (isFailure(working)) return working.kind;
    const reason = "The queue could not run: this thread's folder could not be resolved.";
    notice.set(reason);
    return settle(client, head, reason);
  }
  const result = await runWindowTurn(client, {
    threadId,
    messageId: head.messageId,
    folder,
    agentId: head.agent.id,
  });
  if (result === undefined) return;
  if (isFailure(result)) {
    // Busy: another turn holds the thread; this head starts when it ends.
    if (result.kind === "noMachine" || result.kind === "runnerCapabilityUnavailable") {
      notice.set(reasonLine(result.kind, head.agent.name));
      return result.kind;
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
