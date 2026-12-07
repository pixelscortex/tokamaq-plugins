import { createSignal, onCleanup } from "solid-js";
import type { Id } from "@tokamaq/sdk";
import { state } from "@tokamaq/sdk/client";
import type { Folder } from "./api";

/** Drafts of the new, unsent thread live under this key. */
export const NEW_THREAD = "new";

/**
 * The thread on screen; undefined is the new thread. Not kept across restarts,
 * so opening the app always lands on a new thread.
 */
export const openThread = state<Id<"threads"> | undefined>(undefined);

/** The SDK scopes this namespace to the connected workspace. */
const draftNamespace = state<string | null>(null, { keep: "device" });
const namespace = draftNamespace() ?? draftNamespace.set(crypto.randomUUID());

/** The error line above the composer, shared by the new thread and an open one. */
export const error = state<string | undefined>(undefined);

const MAX_THREAD_DRAFTS = 100;
type Saved = {
  drafts?: Record<string, string>;
  newDraft?: string;
  newFolder?: Folder;
  chosenFolder?: string;
};

export function createChatState(memberId: string) {
  const key = JSON.stringify(["tokamaq.chat.composer", namespace, memberId]);
  const [revision, changed] = createSignal(0, { ownedWrite: true });
  let memory: Saved = {};
  let unavailable = false;
  function read(): Saved {
    revision();
    if (!unavailable) {
      try {
        memory = JSON.parse(localStorage.getItem(key) ?? "{}") as Saved;
      } catch {
        unavailable = true;
      }
    }
    return memory;
  }
  function update(edit: (current: Saved) => void | false) {
    // Read again at write time: another window may already have sent or edited a draft.
    const current = read();
    if (edit(current) === false) return;
    if (!unavailable) {
      try {
        if (Object.keys(current).length) localStorage.setItem(key, JSON.stringify(current));
        else localStorage.removeItem(key);
      } catch {
        unavailable = true;
      }
    }
    changed((n) => n + 1);
  }
  const onStorage = (event: StorageEvent) => {
    if (event.key === key || event.key === null) changed((n) => n + 1);
  };
  window.addEventListener("storage", onStorage);
  onCleanup(() => window.removeEventListener("storage", onStorage));

  function draftIn(saved: Saved, thread: string): string {
    return (thread === NEW_THREAD ? saved.newDraft : saved.drafts?.[thread]) ?? "";
  }

  function writeDraft(saved: Saved, thread: string, text: string) {
    if (thread === NEW_THREAD) {
      if (text) saved.newDraft = text;
      else delete saved.newDraft;
      return;
    }
    const drafts = new Map(Object.entries(saved.drafts ?? {}));
    drafts.delete(thread);
    if (text) drafts.set(thread, text);
    if (drafts.size) saved.drafts = Object.fromEntries([...drafts].slice(-MAX_THREAD_DRAFTS));
    else delete saved.drafts;
  }

  return {
    draftOf: (thread: string) => draftIn(read(), thread),
    setDraft(thread: string, text: string) {
      update((saved) => writeDraft(saved, thread, text));
    },
    clearSent(thread: string, sent: string) {
      update((saved) => {
        if (draftIn(saved, thread) !== sent) return false;
        writeDraft(saved, thread, "");
      });
    },
    newFolder: (): Folder => read().newFolder ?? { kind: "own" },
    chosenFolder: () => read().chosenFolder,
    pickFolder(folder: Folder, remember: boolean) {
      update((saved) => {
        saved.newFolder = folder;
        if (remember && folder.kind === "chosen") saved.chosenFolder = folder.path;
      });
    },
  };
}

export type ChatState = ReturnType<typeof createChatState>;

export function errorText(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}
