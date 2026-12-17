import { splitImages } from "../../shared/media";
import { isDesktopWindow, runnerFailureMessage } from "./runner-failure";
import { createSignal } from "solid-js";
import { isFailure, type Id, type TokamaqClient } from "@tokamaq/sdk";
import { api } from "./api";
import { announceSent, submitDraft, type DraftIntent, type StartedThread } from "./sent";
import { error, errorText, type ChatState } from "./state";

/**
 * One Send, for the new thread and for an open one: store the text, make sure
 * the thread's folder exists on this computer, clear the draft, then announce
 * it. The text stays in the composer until it is stored.
 */
export function createSend(
  client: TokamaqClient,
  options: {
    drafts: Pick<ChatState, "draftOf" | "clearSent">;
    draftKey: () => string;
    threadId?: () => Id<"threads">;
    store: (text: string) => Promise<StartedThread & { first: boolean }>;
  },
) {
  const [sending, setSending] = createSignal(false, { ownedWrite: true });
  async function send(intent: DraftIntent = "steer") {
    const key = options.draftKey();
    const draft = options.drafts.draftOf(key);
    const text = draft.trim();
    if (!text || sending()) return;
    setSending(true);
    error.set(undefined);
    try {
      const threadId = options.threadId?.();
      if (threadId && (await submitDraft({ threadId, text, intent: splitImages(text).ids.length ? "queue" : intent }))) {
        options.drafts.clearSent(key, draft);
        return;
      }
      const stored = await options.store(text);
      options.drafts.clearSent(key, draft);
      if (stored.warning) {
        // Refresh a recoverable worktree binding, preserving the original failure.
        await resolveFolder(client, stored.threadId).catch(() => undefined);
        error.set(stored.warning);
        return;
      }
      let folder: string | undefined;
      try {
        folder = await resolveFolder(client, stored.threadId);
      } catch (cause) {
        // The message is stored; nothing may work in a thread without its folder.
        error.set(`Couldn't make this thread's folder: ${errorText(cause)}`);
        return;
      }
      announceSent({ ...stored, text, folder });
    } catch (cause) {
      error.set(errorText(cause));
    } finally {
      setSending(false);
    }
  }
  async function sendDirect(rawText: string, intent: DraftIntent = "steer") {
    const text = rawText.trim();
    if (!text || sending()) return;
    setSending(true);
    error.set(undefined);
    try {
      const threadId = options.threadId?.();
      if (threadId && (await submitDraft({ threadId, text, intent: splitImages(text).ids.length ? "queue" : intent }))) return;
      const stored = await options.store(text);
      if (stored.warning) {
        // Refresh a recoverable worktree binding, preserving the original failure.
        await resolveFolder(client, stored.threadId).catch(() => undefined);
        error.set(stored.warning);
        return;
      }
      let folder: string | undefined;
      try {
        folder = await resolveFolder(client, stored.threadId);
      } catch (cause) {
        error.set(`Couldn't make this thread's folder: ${errorText(cause)}`);
        return;
      }
      announceSent({ ...stored, text, folder });
    } catch (cause) {
      error.set(errorText(cause));
    } finally {
      setSending(false);
    }
  }
  return { send, sendDirect, sending };
}

export async function resolveFolder(client: TokamaqClient, threadId: Id<"threads">) {
  const path = await client.action(api.folders.resolve, { threadId });
  if (!isFailure(path)) return path ?? undefined;
  if (path.kind !== "noMachine" || isDesktopWindow())
    throw new Error(runnerFailureMessage(path.kind, "Chat", "The Runner couldn’t open this thread’s folder."));
}
