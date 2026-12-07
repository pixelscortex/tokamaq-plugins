import { createRoot, flush } from "solid-js";
import { expect, test, vi } from "vitest";
import { TokamaqClient, type ClientTransport, type Id, type JsonValue } from "@tokamaq/sdk";
import { onSent, type Sent } from "../src/client/api";
import { createSend } from "../src/client/lib/send";
import { createChatState, error, type ChatState } from "../src/client/lib/state";

function openWindow(member = "ari") {
  return createRoot((dispose) => ({ dispose, drafts: createChatState(member) }));
}

const threadId = "chat/threads:t1" as Id<"threads">;
const messageId = "chat/messages:m1" as Id<"messages">;

/** A window's client: the server stores the message; a caller action makes the folder (or fails). */
function client(folder: (() => Promise<JsonValue>) | undefined, log: string[]) {
  const transport = {
    mutation: async () => {
      log.push("stored");
      return null;
    },
    action: async (name: string) => {
      log.push(name);
      return folder ? folder() : { failed: true, kind: "noMachine", data: null };
    },
  } as unknown as ClientTransport;
  return new TokamaqClient(transport);
}

async function sendOnce(folder: (() => Promise<JsonValue>) | undefined) {
  const log: string[] = [];
  const seen: Sent[] = [];
  const stop = onSent((sent) => {
    log.push("announced");
    seen.push(sent);
  });
  const { drafts, dispose: closeWindow } = openWindow();
  drafts.setDraft("draft", "  Add a CSV export ");
  flush();
  const c = client(folder, log);
  // The Send runs from an event handler in the app, outside any component scope.
  const { send, dispose } = createRoot((dispose) => ({
    dispose,
    ...createSend(c, {
      drafts,
      draftKey: () => "draft",
      store: async () => {
        await c.mutation({} as never, {} as never);
        return { threadId, messageId, first: true };
      },
    }),
  }));
  try {
    await send();
    flush();
    dispose();
  } finally {
    closeWindow();
    stop();
  }
  return { log, seen, draft: drafts.draftOf("draft") };
}

test("a Send is announced once stored and once its folder exists on this computer", async () => {
  const { log, seen, draft } = await sendOnce(async () => "/home/sam/invoices-app");
  expect(log).toEqual(["stored", "chat/folders:resolve", "announced"]);
  expect(seen).toEqual([
    { threadId, messageId, text: "Add a CSV export", folder: "/home/sam/invoices-app", first: true },
  ]);
  expect(draft).toBe("");
});

test("a Send whose folder cannot be made is kept but never announced", async () => {
  const { log, seen, draft } = await sendOnce(async () => {
    throw new Error("disk full");
  });
  expect(log).toEqual(["stored", "chat/folders:resolve"]);
  expect(seen).toEqual([]);
  expect(draft).toBe("");
  expect(error()).toBe("Couldn't make this thread's folder: disk full");
});

test("in a window without a Runner a Send is announced with no folder", async () => {
  const { log, seen } = await sendOnce(undefined);
  expect(log).toEqual(["stored", "chat/folders:resolve", "announced"]);
  expect(seen[0]?.folder).toBeUndefined();
});

async function reopened(member: string) {
  vi.resetModules();
  const { createChatState: create } = await import("../src/client/lib/state");
  return createRoot((dispose) => ({ dispose, drafts: create(member) }));
}

function sender(drafts: ChatState, draftKey: string, store: () => Promise<void> = async () => {}) {
  const c = client(async () => "/home/sam", []);
  return createRoot((dispose) => ({
    dispose,
    ...createSend(c, {
      drafts,
      draftKey: () => draftKey,
      store: async () => {
        await store();
        return { threadId, messageId, first: false };
      },
    }),
  }));
}

test("on the same device, another account sees none of the first account's drafts or folder picks", async () => {
  const a = await reopened("account-a");
  a.drafts.setDraft("new", "Start a new thread");
  a.drafts.setDraft(threadId, "Continue this thread");
  const folder = { kind: "chosen", path: "/home/sam/invoices-app" } as const;
  a.drafts.pickFolder(folder, true);
  a.dispose();

  const b = await reopened("account-b");
  expect(b.drafts.draftOf("new")).toBe("");
  expect(b.drafts.draftOf(threadId)).toBe("");
  expect(b.drafts.newFolder()).toEqual({ kind: "own" });
  expect(b.drafts.chosenFolder()).toBeUndefined();
  b.drafts.setDraft("new", "Another person's draft");
  b.dispose();

  const returned = await reopened("account-a");
  expect(returned.drafts.draftOf("new")).toBe("Start a new thread");
  expect(returned.drafts.draftOf(threadId)).toBe("Continue this thread");
  expect(returned.drafts.newFolder()).toEqual(folder);
  expect(returned.drafts.chosenFolder()).toBe(folder.path);
  returned.dispose();
});

test("a second window editing another thread cannot restore sent or cleared drafts", async () => {
  const first = await reopened("two-windows");
  first.drafts.setDraft(threadId, "Send this");
  first.drafts.setDraft("cleared", "Remove this");
  const second = await reopened("two-windows");
  expect(second.drafts.draftOf(threadId)).toBe("Send this");

  const sending = sender(first.drafts, threadId);
  await sending.send();
  first.drafts.setDraft("cleared", "");
  second.drafts.setDraft("another-thread", "Keep this");
  sending.dispose();
  first.dispose();
  second.dispose();

  const third = await reopened("two-windows");
  expect(third.drafts.draftOf(threadId)).toBe("");
  expect(third.drafts.draftOf("cleared")).toBe("");
  expect(third.drafts.draftOf("another-thread")).toBe("Keep this");
  third.dispose();
});

test("overlapping sends from two windows clear only their own drafts", async () => {
  const member = "overlapping-writes";
  const first = await reopened(member);
  const second = await reopened(member);
  first.drafts.setDraft(threadId, "First message");
  second.drafts.setDraft("other", "Second message");

  let release!: () => void;
  const stored = new Promise<void>((resolve) => (release = resolve));
  const firstSend = sender(first.drafts, threadId, () => stored);
  const secondSend = sender(second.drafts, "other", () => stored);
  try {
    const sending = [firstSend.send(), secondSend.send()];
    release();
    second.drafts.setDraft("unsent", "Keep this");
    await Promise.all(sending);

    const third = await reopened(member);
    try {
      expect(third.drafts.draftOf(threadId)).toBe("");
      expect(third.drafts.draftOf("other")).toBe("");
      expect(third.drafts.draftOf("unsent")).toBe("Keep this");
    } finally {
      third.dispose();
    }
  } finally {
    firstSend.dispose();
    secondSend.dispose();
    first.dispose();
    second.dispose();
  }
});

test("a successful send clears the stored draft after a transient write failure", async () => {
  const member = "temporary-storage-failure";
  const first = await reopened(member);
  first.drafts.setDraft(threadId, "Send this");
  const write = vi.spyOn(Storage.prototype, "setItem").mockImplementationOnce(() => {
    throw new Error("Cannot write to storage");
  });
  const sending = sender(first.drafts, threadId);
  try {
    first.drafts.setDraft("other", "An unsaved edit");
    expect(write).toHaveBeenCalledOnce();
    expect(first.drafts.draftOf("other")).toBe("An unsaved edit");
    await sending.send();
    expect(first.drafts.draftOf("other")).toBe("An unsaved edit");
    first.drafts.setDraft("other", "Edit after storage recovers");

    const second = await reopened(member);
    try {
      expect(second.drafts.draftOf(threadId)).toBe("");
      expect(second.drafts.draftOf("other")).toBe("Edit after storage recovers");
    } finally {
      second.dispose();
    }
  } finally {
    write.mockRestore();
    sending.dispose();
    first.dispose();
  }
});

test.each(["same window", "another window"])("an edit during a delayed Send survives reopening (%s)", async (where) => {
  const member = `delayed-${where}`;
  const first = await reopened(member);
  const second = await reopened(member);
  first.drafts.setDraft(threadId, "Send this ");
  let release!: () => void;
  const stored = new Promise<void>((resolve) => (release = resolve));
  const sending = sender(first.drafts, threadId, () => stored);
  const pending = sending.send();
  // Even a whitespace edit changes which draft was sent.
  (where === "same window" ? first : second).drafts.setDraft(threadId, " Send this");
  release();
  await pending;
  sending.dispose();
  first.dispose();
  second.dispose();

  const third = await reopened(member);
  expect(third.drafts.draftOf(threadId)).toBe(" Send this");
  third.dispose();
});

test("only the 100 most recently edited thread drafts are kept, alongside the new draft", async () => {
  const first = await reopened("many-drafts");
  first.drafts.setDraft("new", "New draft");
  for (let i = 0; i <= 100; i++) first.drafts.setDraft(`thread-${i}`, "Draft");
  first.dispose();

  const second = await reopened("many-drafts");
  expect(second.drafts.draftOf("thread-0")).toBe("");
  expect(second.drafts.draftOf("thread-1")).toBe("Draft");
  expect(second.drafts.draftOf("thread-100")).toBe("Draft");
  expect(second.drafts.draftOf("new")).toBe("New draft");
  second.dispose();
});
