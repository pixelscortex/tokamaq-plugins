import { runnerFailureMessage } from "../lib/runner-failure";
import { For, Show, createEffect, createMemo, onCleanup } from "solid-js";
import type { JSX } from "@solidjs/web";
import { authCaller, isFailure, type Id, type TokamaqClient } from "@tokamaq/sdk";
import { Region, useClient, usePageTitle, useQuery, useShortcuts, view } from "@tokamaq/sdk/client";
import { Button, ScrollArea, StatusIcon, icons } from "@tokamaq/ui";
import { chatThreads, recentFolders, startLocalThread, useThreadList } from "../lib/thread-folders";
import { api, type Folder, type Thread } from "../lib/api";
import { createFollow } from "../lib/follow";
import { chatIcon } from "../lib/icons";
import { createSend } from "../lib/send";
import { formatQuoteComment } from "../lib/quote-comment";
import { startWithFolder } from "../lib/sent";
import { NEW_THREAD, createChatState, error, errorText, openThread, type ChatState } from "../lib/state";
import { Composer, focusComposer } from "../ui/composer";
import { Empty } from "../ui/empty";
import { Message } from "../ui/message";
import { Header } from "../ui/thread-header";
import { ThreadList } from "../ui/thread-list";

export const Chat = view({ route: "/", icon: chatIcon }, () => {
  const client = useClient();
  const caller = useQuery(client, authCaller, () => ({}));
  const shortcuts = useShortcuts();
  const all = useThreadList(() => caller.data());
  const threads = createMemo(() => {
    const list = all();
    return list && chatThreads(list);
  });
  const current = () => threads()?.find((thread) => thread._id === openThread());
  // A thread leaves the screen once it has been listed and then disappears,
  // deleted here or in another window. A thread created a moment ago may not
  // be listed yet, so absence alone does not close it.
  const listed = new Set<string>();
  createEffect(
    () => threads(),
    (list) => {
      if (!list) return;
      for (const thread of all() ?? []) listed.add(thread._id);
      const id = openThread();
      if (id && listed.has(id) && !list.some((thread) => thread._id === id)) openThread.set(undefined);
    },
  );
  usePageTitle(() => current()?.title ?? "New thread");

  function newThread() {
    openThread.set(undefined);
    error.set(undefined);
    focusComposer();
  }
  const apple = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);
  onCleanup(shortcuts.registerShortcut(apple ? "Meta+n" : "Control+n", newThread));

  return (
    <>
      <Region.Sidebar>
        <ThreadList
          threads={threads()}
          current={openThread()}
          onOpen={(id) => {
            openThread.set(id);
            error.set(undefined);
          }}
          onNew={newThread}
        />
      </Region.Sidebar>
      <Region.Header>
        <Show when={current()}>
          {(thread) => (
            <ThreadHeader thread={thread()} parentTitle={threads()?.find((candidate) =>
              candidate._id === thread().parentThreadId)?.title} />
          )}
        </Show>
      </Region.Header>
      <section
        aria-label="Chat"
        data-thread-id={openThread() ?? ""}
        class="flex h-full min-h-0 flex-1 flex-col"
      >
        <Show keyed when={caller.data()?.user.id}>
          {(memberId) => {
            const drafts = createChatState(memberId);
            return (
              <Show keyed when={openThread()} fallback={<NewThread client={client} drafts={drafts} threads={threads()} />}>
                {(threadId: Id<"threads">) => (
                  <OpenThread
                    client={client}
                    drafts={drafts}
                    threadId={threadId}
                    folder={current()?.folder}
                    currentUserName={caller.data()?.user.name}
                  />
                )}
              </Show>
            );
          }}
        </Show>
      </section>
    </>
  );
});

/**
 * The new thread: icon, heading, folders and the composer, centred. Nothing is
 * stored until the first Send, which creates the thread and its first message.
 */
function NewThread(props: { client: TokamaqClient; drafts: ChatState; threads?: Thread[] }): JSX.Element {
  const recent = () => recentFolders(props.threads);
  const sender = createSend(props.client, {
    drafts: props.drafts,
    draftKey: () => NEW_THREAD,
    async store(text) {
      const folder = props.drafts.newFolder();
      const prepared = folder.kind === "chosen" ? await startWithFolder(text, folder.path) : null;
      const started = prepared ?? (folder.kind === "chosen"
        ? await startLocalThread(props.client, text, folder.path)
        : await props.client.mutation(api.threads.start, { text }));
      openThread.set(started.threadId);
      return { ...started, first: true };
    },
  });
  const folders = () => {
    const list = recent();
    const picked = props.drafts.chosenFolder();
    return picked && !list.includes(picked) ? [picked, ...list] : list;
  };
  function pickFolder(folder: Folder) {
    props.drafts.pickFolder(folder, folder.kind === "chosen" && !(recent()).includes(folder.path));
  }
  return (
    <div class="flex min-h-0 flex-1 flex-col items-center justify-center gap-8 overflow-y-auto p-12">
      <Empty folders={folders()} folder={props.drafts.newFolder()} onFolder={pickFolder} />
      {/* The same column as an open thread's composer, so it does not change width on the first Send. */}
      <div class="flex w-full max-w-thread flex-col gap-2">
        <ErrorLine />
        <Composer
          threadId={undefined}
          folder={props.drafts.newFolder()}
          draft={props.drafts.draftOf(NEW_THREAD)}
          sending={sender.sending()}
          onDraft={(text) => props.drafts.setDraft(NEW_THREAD, text)}
          onSend={() => void sender.send()}
        />
      </div>
    </div>
  );
}

/** An open thread: its messages, live, above the composer. */
export function OpenThread(props: {
  client: TokamaqClient;
  drafts: ChatState;
  threadId: Id<"threads">;
  folder: Folder | undefined;
  currentUserName?: string;
}): JSX.Element {
  const messages = useQuery(props.client, api.messages.list, () => ({ threadId: props.threadId }));
  const follow = createFollow();
  const sender = createSend(props.client, {
    drafts: props.drafts,
    draftKey: () => props.threadId,
    threadId: () => props.threadId,
    async store(text) {
      const messageId = await props.client.mutation(api.messages.post, { threadId: props.threadId, text });
      follow.jump();
      return { threadId: props.threadId, messageId, first: false };
    },
  });
  let box: HTMLDivElement | undefined;
  let content: HTMLDivElement | undefined;
  const attach = () => box && content && follow.attach(box, content);
  const list = () => messages.data() ?? [];
  // The messages and the composer share one column: the same padding and the
  // same width, centred in the same box (the scrollbar lies over the edge and
  // takes no room), so their edges line up.
  return (
    <div class="relative flex min-h-0 flex-1 flex-col">
      <ScrollArea
        class="min-h-0 flex-1"
        viewportRef={(element) => {
          box = element;
          queueMicrotask(attach);
        }}
      >
        <div class="flex flex-1 flex-col items-center px-8">
          <div
            ref={(element) => (content = element)}
            role="log"
            aria-label="Conversation"
            class="mt-auto flex w-full max-w-thread flex-col pt-6 pb-6"
          >
            <For each={list()} keyed={(row) => row._id}>
              {(row, index) => (
                <Message
                  message={row()}
                  threadId={props.threadId}
                  next={list()[index() + 1]}
                  isLast={index() === list().length - 1}
                  currentUserName={props.currentUserName}
                  onInlineComment={(entry) => sender.sendDirect(formatQuoteComment(entry))}
                />
              )}
            </For>
          </div>
        </div>
      </ScrollArea>
      <div class="flex shrink-0 justify-center px-8 pb-4">
        <div class="flex w-full max-w-thread flex-col gap-2">
          <ErrorLine extra={messages.error()?.message} />
          <Composer
            threadId={props.threadId}
            folder={props.folder}
            draft={props.drafts.draftOf(props.threadId)}
            sending={sender.sending()}
            onDraft={(text) => props.drafts.setDraft(props.threadId, text)}
            onSend={(intent) => void sender.send(intent)}
          />
        </div>
      </div>
    </div>
  );
}

function ErrorLine(props: { extra?: string }): JSX.Element {
  return (
    <Show when={error() ?? props.extra}>
      {(text) => (
        <div role="alert" class="flex items-center gap-2 ps-1 text-row text-ink-2">
          <StatusIcon status="failed" />
          <span class="min-w-0 flex-1 break-words">{text()}</span>
          <Button variant="ghost" icon={icons.close} label="Dismiss" onClick={() => error.set(undefined)} />
        </div>
      )}
    </Show>
  );
}


/** The same rename, delete, folder and plugin controls in every conversation surface. */
export function ThreadHeader(props: {
  thread: Thread;
  parentTitle?: string;
  hideFolder?: boolean;
  surface?: string;
  archiveLabel?: string | null;
}) {
  const client = useClient();
  return (
    <Header
      thread={props.thread}
      hideFolder={props.hideFolder}
      parentTitle={props.parentTitle}
      surface={props.surface}
      archiveLabel={props.archiveLabel === null ? undefined :
        props.archiveLabel ?? (props.thread.archived ? "Unarchive" : "Archive")}
      onArchive={() => client.mutation(api.threads.setArchived, {
        threadId: props.thread._id, archived: !props.thread.archived,
      })}
      onRename={(title) =>
        client.mutation(api.threads.rename, { threadId: props.thread._id, title }).then(
          () => {},
          (cause: unknown) => {
            error.set(`Rename failed: ${errorText(cause)}`);
          },
        )
      }
      onDelete={async () => {
        const args = { threadId: props.thread._id };
        const deletion = await client.action(api.threads.removeLocal, args);
        if (isFailure(deletion)) {
          if (deletion.kind !== "noMachine")
            throw new Error(runnerFailureMessage(deletion.kind, "Chat", "The Runner couldn’t delete this thread."));
          await client.mutation(api.threads.remove, args);
        }
        if (openThread() === args.threadId) openThread.set(undefined);
        if (!isFailure(deletion) && deletion?.warning) error.set(deletion.warning);
      }}
    />
  );
}
