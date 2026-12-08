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

export function showThread(threadId: Id<"threads">) {
  openThread.set(threadId);
  error.set(undefined);
}

export function showNotice(message: string) {
  error.set(message);
}

const MAX_THREAD_DRAFTS = 100;
type Saved = {
  drafts?: Record<string, string>;
  newDraft?: string;
  newFolder?: Folder;
  chosenFolder?: string;
};

type Edit = (saved: Saved) => void | false;
const FOLDER_PICK = Symbol();

export function createChatState(memberId: string) {
  const key = JSON.stringify(["tokamaq.chat.composer", namespace, memberId]);
  const [revision, changed] = createSignal(0, { ownedWrite: true });
  const pending = new Map<string | symbol, Edit>();
  let stored: Saved = {};

  function load(): Saved {
    return (stored = JSON.parse(localStorage.getItem(key) ?? "{}") as Saved);
  }
  function withPending(): Saved {
    const visible = { ...stored };
    for (const edit of pending.values()) edit(visible);
    return visible;
  }
  function read(): Saved {
    revision();
    try {
      load();
    } catch {
      // Keep the last readable record while storage is unavailable.
    }
    return withPending();
  }
  function update(entry: string | symbol, edit: Edit) {
    try {
      // Read, edit and write the shared record synchronously, before notifying the UI.
      const current = { ...load() };
      if (pending.has(entry) && edit(withPending()) === false) return;
      if (edit(current) === false) {
        if (!pending.delete(entry)) return;
      } else {
        if (Object.keys(current).length) localStorage.setItem(key, JSON.stringify(current));
        else localStorage.removeItem(key);
        stored = current;
        pending.delete(entry);
      }
    } catch {
      // Keep the edit visible here without using it as the base for another write.
      if (edit(withPending()) === false) return;
      pending.set(entry, edit);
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
      update(thread, (saved) => writeDraft(saved, thread, text));
    },
    clearSent(thread: string, sent: string) {
      update(thread, (saved) => {
        if (draftIn(saved, thread) !== sent) return false;
        writeDraft(saved, thread, "");
      });
    },
    newFolder: (): Folder => read().newFolder ?? { kind: "own" },
    chosenFolder: () => read().chosenFolder,
    pickFolder(folder: Folder, remember: boolean) {
      update(FOLDER_PICK, (saved) => {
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
