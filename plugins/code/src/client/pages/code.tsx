import { For, Show, createEffect, createMemo, createSignal } from "solid-js";
import type { JSX } from "@solidjs/web";
import { authCaller, createApi, isFailure, type FunctionReference, type Id } from "@tokamaq/sdk";
import { Region, state, useClient, usePageTitle, useQuery, view } from "@tokamaq/sdk/client";
import { Button, Icon, ScrollArea, StatusIcon, icons } from "@tokamaq/ui";
import {
  Composer,
  Message,
  announceSent,
  formatQuoteComment,
  resolveFolder,
  submitDraft,
  type DraftIntent,
  type Folder,
  type MessageDoc,
  type Thread,
} from "plugin:chat/client";
import { api } from "../../server/_generated/api";
import { groupCodeThreads, type ProjectGroup } from "../../shared/project-groups";
import { openReview, review } from "../lib/changes";
import { CodeSidebar } from "../ui/code-sidebar";
import { FilesPanel } from "../ui/files-panel";
import { BranchChip, ReviewToggle } from "../ui/thread-header";

const CODE_TAB_ICON =
  "M24 12L18.3431 17.6569L16.9289 16.2426L21.1716 12L16.9289 7.75736L18.3431 6.34315L24 12ZM2.82843 12L7.07107 16.2426L5.65685 17.6569L0 12L5.65685 6.34315L7.07107 7.75736L2.82843 12ZM9.78845 21H7.66009L14.2116 3H16.3399L9.78845 21Z";

const ARROW_LEFT =
  "M7.82843 10.9999H20V12.9999H7.82843L13.1924 18.3638L11.7782 19.778L4 11.9999L11.7782 4.22168L13.1924 5.63589L7.82843 10.9999Z";

const chatApi = createApi<{
  threads: {
    list: FunctionReference<"query", Record<string, never>, Thread[]>;
    start: FunctionReference<"mutation", { text: string; folder: Folder }, { threadId: Id<"threads">; messageId: Id<"messages"> }>;
  };
  messages: {
    list: FunctionReference<"query", { threadId: Id<"threads"> }, MessageDoc[]>;
    post: FunctionReference<"mutation", { threadId: Id<"threads">; text: string }, Id<"messages">>;
  };
}>("chat");

const activeCodeThread = state<Id<"threads"> | undefined>(undefined);

export const Code = view({ route: "/", title: "Code", icon: CODE_TAB_ICON }, () => {
  const client = useClient();
  const caller = useQuery(client, authCaller, () => ({}));
  const threads = useQuery(client, chatApi.threads.list, () => ({}));
  const projects = useQuery(client, api.projects.list, () => ({}));
  const [draft, setDraft] = createSignal("");
  const [sending, setSending] = createSignal(false);
  const [newProject, setNewProject] = createSignal<ProjectGroup<Thread> | undefined>(undefined);
  const [sendError, setSendError] = createSignal<string>();

  const allThreads = () => threads.data() ?? [];
  const grouped = createMemo(() => groupCodeThreads(projects.data() ?? [], allThreads()));

  // Auto-select the most recent code thread when entering the Code tab.
  createEffect(
    () => `${activeCodeThread() ?? ""}:${newProject()?.id ?? ""}:${grouped().groups.length}`,
    () => {
      if (activeCodeThread() || newProject()) return;
      const first = grouped().groups[0]?.threads[0]?.thread._id;
      if (first) activeCodeThread.set(first as Id<"threads">);
    },
  );

  const currentThread = createMemo(() => {
    const id = activeCodeThread();
    return id ? allThreads().find((t) => t._id === id) : undefined;
  });

  const parentThread = createMemo(() => {
    const pid = currentThread()?.parentThreadId;
    return pid ? allThreads().find((t) => t._id === pid) : undefined;
  });

  const childThreads = createMemo(() => {
    const id = currentThread()?._id;
    if (!id) return [];
    return allThreads()
      .filter((t) => t.parentThreadId === id)
      .sort((a, b) => b.updatedAt - a.updatedAt);
  });

  usePageTitle(() => currentThread()?.title ?? (newProject() ? `New thread · ${newProject()!.name}` : "Code"));

  async function sendInExisting(text: string, intent: DraftIntent = "steer") {
    const thread = currentThread();
    const trimmed = text.trim();
    if (!thread || !trimmed || sending()) return;
    setSending(true);
    setSendError(undefined);
    try {
      if (await submitDraft({ threadId: thread._id, text: trimmed, intent })) {
        setDraft("");
        return;
      }
      const messageId = await client.mutation(chatApi.messages.post, { threadId: thread._id, text: trimmed });
      setDraft("");
      const folder = await resolveFolder(client, thread._id);
      announceSent({ threadId: thread._id, messageId, text: trimmed, folder, first: false });
    } catch (err) {
      setSendError(err instanceof Error ? err.message : "Could not send message.");
    } finally {
      setSending(false);
    }
  }

  async function startInProject(text: string) {
    const proj = newProject();
    const trimmed = text.trim();
    if (!proj || !trimmed || sending()) return;
    const primary = proj.repos[0];
    if (!primary) return;
    setSending(true);
    setSendError(undefined);
    try {
      const started = await client.mutation(chatApi.threads.start, {
        text: trimmed,
        folder: { kind: "chosen", path: primary },
      });
      for (const extra of proj.repos.slice(1)) {
        await client.mutation(api["repo-data"].attach, { threadId: started.threadId, path: extra }).catch(() => {});
      }
      setDraft("");
      setNewProject(undefined);
      activeCodeThread.set(started.threadId);
      openReview(started.threadId);
      const folder = await resolveFolder(client, started.threadId);
      announceSent({
        threadId: started.threadId,
        messageId: started.messageId,
        text: trimmed,
        folder,
        first: true,
      });
    } catch (err) {
      setSendError(err instanceof Error ? err.message : "Could not start code thread.");
    } finally {
      setSending(false);
    }
  }

  const headerProps = createMemo(() => {
    const thread = currentThread();
    if (!thread) return undefined;
    return {
      thread,
      parentTitle: parentThread()?.title,
      onRename: async () => {},
      onDelete: async () => {},
    };
  });

  return (
    <>
      <Region.Sidebar>
        <CodeSidebar
          projects={projects.data() ?? []}
          threads={allThreads()}
          currentThreadId={activeCodeThread()}
          onSelectThread={(threadId) => {
            setNewProject(undefined);
            setSendError(undefined);
            activeCodeThread.set(threadId);
          }}
          onNewThreadInProject={(group) => {
            activeCodeThread.set(undefined);
            setSendError(undefined);
            setNewProject(group);
          }}
          onCreateProject={async (input) => {
            const res = await client.mutation(api.projects.create, input);
            if (isFailure(res)) throw new Error("Could not create project.");
          }}
        />
      </Region.Sidebar>

      <Region.Header>
        <Show when={headerProps()}>
          {(hp) => (
            <div class="flex min-w-0 flex-1 items-center justify-between gap-2">
              <div class="flex min-w-0 items-center gap-2">
                <Show when={parentThread()}>
                  {(parent) => (
                    <button
                      type="button"
                      onClick={() => activeCodeThread.set(parent()._id)}
                      class="inline-flex h-6 shrink-0 items-center gap-1 rounded-sm border border-edge-soft surface-chip px-2 text-label text-ink-2 transition-colors hover:text-ink"
                    >
                      <Icon path={ARROW_LEFT} size={12} />
                      <span class="max-w-[160px] truncate">{parent().title}</span>
                    </button>
                  )}
                </Show>
                <span class="truncate text-row font-medium text-ink">{hp().thread.title}</span>
                <BranchChip {...hp()} />
              </div>
              <ReviewToggle {...hp()} />
            </div>
          )}
        </Show>
      </Region.Header>

      <Show when={currentThread() && review()?.threadId === currentThread()!._id}>
        <Region.Panel>
          <FilesPanel threadId={currentThread()!._id} />
        </Region.Panel>
      </Show>

      <section aria-label="Code workspace" data-part="code-workspace" class="flex h-full min-h-0 flex-1 flex-col">
        <Show
          when={currentThread()}
          fallback={
            <Show
              when={newProject()}
              fallback={
                <div class="flex flex-1 flex-col items-center justify-center gap-2 p-12 text-center">
                  <Icon path={CODE_TAB_ICON} size={16} class="text-ink-3" />
                  <p class="text-row font-medium text-ink">Code workspace</p>
                  <p class="max-w-sm text-label text-ink-3">
                    Pick a thread from the sidebar or click + on a project to start a multi-repo coding thread.
                  </p>
                </div>
              }
            >
              {(proj) => (
                <div class="flex min-h-0 flex-1 flex-col items-center justify-center gap-6 p-12">
                  <div class="flex flex-col items-center gap-2 text-center">
                    <h2 class="text-row font-medium text-ink">New thread in {proj().name}</h2>
                    <p class="text-label text-ink-3">
                      {proj().repos.length} {proj().repos.length === 1 ? "repository" : "repositories"} will be attached automatically.
                    </p>
                  </div>
                  <div class="flex w-full max-w-thread flex-col gap-2">
                    <Show when={sendError()}>
                      {(msg) => <p role="alert" class="text-label text-removed">{msg()}</p>}
                    </Show>
                    <Composer
                      threadId={undefined}
                      folder={proj().repos[0] ? { kind: "chosen", path: proj().repos[0]! } : undefined}
                      draft={draft()}
                      sending={sending()}
                      onDraft={setDraft}
                      onSend={() => void startInProject(draft())}
                    />
                  </div>
                </div>
              )}
            </Show>
          }
        >
          {(thread) => (
            <CodeThreadStage
              thread={thread()}
              childThreads={childThreads()}
              currentUserName={caller.data()?.user.name}
              draft={draft()}
              sending={sending()}
              sendError={sendError()}
              onDraft={setDraft}
              onSelectThread={(id) => activeCodeThread.set(id)}
              onSend={(text, intent) => sendInExisting(text, intent)}
            />
          )}
        </Show>
      </section>
    </>
  );
});

function CodeThreadStage(props: {
  readonly thread: Thread;
  readonly childThreads: readonly Thread[];
  readonly currentUserName?: string;
  readonly draft: string;
  readonly sending: boolean;
  readonly sendError?: string;
  readonly onDraft: (text: string) => void;
  readonly onSelectThread: (id: Id<"threads">) => void;
  readonly onSend: (text: string, intent?: DraftIntent) => Promise<void>;
}): JSX.Element {
  const client = useClient();
  const messages = useQuery(client, chatApi.messages.list, () => ({ threadId: props.thread._id }));

  return (
    <div class="relative flex min-h-0 flex-1 flex-col">
      <ScrollArea class="min-h-0 flex-1">
        <div class="flex flex-1 flex-col items-center px-8">
          <div class="mt-auto flex w-full max-w-thread flex-col pt-6 pb-6">
            <Show when={props.childThreads.length > 0}>
              <div
                data-part="spawned-agents-block"
                class="mb-6 flex flex-col overflow-hidden rounded-md border border-edge-soft surface-tray"
              >
                <div class="flex h-8 items-center justify-between border-b border-edge-soft px-3">
                  <span class="text-label font-medium text-ink-2">
                    Spawned {props.childThreads.length} {props.childThreads.length === 1 ? "agent" : "agents"}
                  </span>
                </div>
                <For each={props.childThreads} keyed={(c) => c._id}>
                  {(child) => (
                    <button
                      type="button"
                      onClick={() => props.onSelectThread(child()._id)}
                      class="flex h-9 items-center justify-between gap-2 border-b border-edge-soft px-3 text-left last:border-b-0 hover:bg-hover"
                    >
                      <div class="flex min-w-0 items-center gap-2">
                        <StatusIcon status="done" />
                        <span class="truncate text-row text-ink">{child().title}</span>
                      </div>
                      <span class="shrink-0 text-label text-ink-3">Open →</span>
                    </button>
                  )}
                </For>
              </div>
            </Show>

            <For each={messages.data() ?? []} keyed={(row) => row._id}>
              {(row, index) => (
                <Message
                  message={row()}
                  threadId={props.thread._id}
                  next={(messages.data() ?? [])[index() + 1]}
                  isLast={index() === (messages.data() ?? []).length - 1}
                  currentUserName={props.currentUserName}
                  onInlineComment={(entry) => props.onSend(formatQuoteComment(entry))}
                />
              )}
            </For>
          </div>
        </div>
      </ScrollArea>

      <div class="flex shrink-0 justify-center px-8 pb-4">
        <div class="flex w-full max-w-thread flex-col gap-2">
          <Show when={props.sendError}>
            {(msg) => <p role="alert" class="text-label text-removed">{msg()}</p>}
          </Show>
          <Composer
            threadId={props.thread._id}
            folder={props.thread.folder}
            draft={props.draft}
            sending={props.sending}
            onDraft={props.onDraft}
            onSend={(intent) => void props.onSend(props.draft, intent)}
          />
        </div>
      </div>
    </div>
  );
}
