import { Show, createEffect, createMemo, createSignal } from "solid-js";
import { authCaller, isFailure, type Id } from "@tokamaq/sdk";
import { Region, state, useClient, usePageTitle, useQuery, useMutation, view } from "@tokamaq/sdk/client";
import { Icon } from "@tokamaq/ui";
import {
  Composer,
  OpenThread,
  ThreadHeader,
  createChatState,
  showNotice,
  announceSent,
  onShowThread,
  resolveFolder,
  startLocalThread,
  useThreadList,
  type Thread,
} from "plugin:chat/client";
import { api } from "../../server/_generated/api";
import { groupCodeThreads, type ProjectGroup } from "../../shared/project-groups";
import { useAgentStatuses } from "../lib/agent-status";
import { openReview } from "../lib/changes";
import { CodeSidebar } from "../ui/code-sidebar";

const CODE_TAB_ICON =
  "M24 12L18.3431 17.6569L16.9289 16.2426L21.1716 12L16.9289 7.75736L18.3431 6.34315L24 12ZM2.82843 12L7.07107 16.2426L5.65685 17.6569L0 12L5.65685 6.34315L7.07107 7.75736L2.82843 12ZM9.78845 21H7.66009L14.2116 3H16.3399L9.78845 21Z";

const ARROW_LEFT =
  "M7.82843 10.9999H20V12.9999H7.82843L13.1924 18.3638L11.7782 19.778L4 11.9999L11.7782 4.22168L13.1924 5.63589L7.82843 10.9999Z";

const activeCodeThread = state<Id<"threads"> | undefined>(undefined);

export const Code = view({ route: "/", title: "Code", icon: CODE_TAB_ICON }, () => {
  const client = useClient();
  const caller = useQuery(client, authCaller, () => ({}));
  const threads = useThreadList(() => caller.data());
  const projects = useQuery(api.projects.list);
  const createProject = useMutation(api.projects.create);
  const attachRepo = useMutation(api["repo-data"].attach);
  const [projectDrafts, setProjectDrafts] = createSignal<Record<string, string>>({});
  const draft = () => projectDrafts()[newProject()?.id ?? ""] ?? "";
  const setDraft = (id: string, value: string) => setProjectDrafts((all) => ({ ...all, [id]: value }));
  const [sending, setSending] = createSignal(false);
  const [newProject, setNewProject] = createSignal<ProjectGroup<Thread> | undefined>(undefined);
  const [sendError, setSendError] = createSignal<string>();

  const allThreads = () => threads() ?? [];
  const grouped = createMemo(() => groupCodeThreads(projects() ?? [], allThreads()));

  const members = createMemo(() => {
    const map = new Map<string, Thread>();
    for (const group of grouped()) for (const { thread, children } of group.threads) {
      map.set(thread._id, thread);
      for (const child of children) map.set(child._id, child);
    }
    return map;
  });
  const statuses = useAgentStatuses(client, () => [...members().keys()]);
  const currentThread = createMemo(() => members().get(activeCodeThread() ?? ""));
  // Bindings can arrive after the project list without changing the number of groups.
  createEffect(
    () => [members(), activeCodeThread(), newProject(), sending()] as const,
    ([list, selected, composing, busy]) => {
      if (busy || composing || (selected && list.has(selected))) return;
      const first = [...list.values()].find((thread) => !thread.archived && !thread.parentThreadId)?._id;
      if (first !== selected) activeCodeThread.set(first);
    },
  );

  const parentThread = createMemo(() => {
    const pid = currentThread()?.parentThreadId;
    return pid ? allThreads().find((t) => t._id === pid) : undefined;
  });

  // A delegated task's Open (ai's Delegated rows, drawn in this page's messages) shows its child
  // thread here when Code lists it, instead of only in chat.
  onShowThread((threadId) => {
    if (!members().has(threadId)) return false;
    setNewProject(undefined);
    activeCodeThread.set(threadId);
    return true;
  });

  usePageTitle(() => currentThread()?.title ?? (newProject() ? `New thread · ${newProject()!.name}` : "Code"));

  async function startInProject(text: string) {
    const proj = newProject();
    const trimmed = text.trim();
    if (!proj || !trimmed || sending()) return;
    const primary = proj.repos[0];
    if (!primary) return;
    setSending(true);
    setSendError(undefined);
    try {
      const started = await startLocalThread(client, trimmed, primary, {
        surface: "code", ...(proj.savedId && { projectId: proj.savedId }),
      });
      if (projectDrafts()[proj.id] === text) setDraft(proj.id, "");
      if (newProject()?.id === proj.id) {
        setNewProject(undefined);
        activeCodeThread.set(started.threadId);
      }
      if ("warning" in started && started.warning) throw new Error(started.warning);
      for (const extra of proj.repos.slice(1)) {
        await attachRepo({ threadId: started.threadId, path: extra });
      }
      if (activeCodeThread() === started.threadId) openReview(started.threadId);
      const folder = await resolveFolder(client, started.threadId);
      announceSent({
        threadId: started.threadId,
        messageId: started.messageId,
        text: trimmed,
        folder,
        first: true,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : "Could not start code thread.";
      if (newProject()) setSendError(message);
      else showNotice(message);
    } finally {
      setSending(false);
    }
  }

  return (
    <>
      <Region.Sidebar>
        <CodeSidebar
          projects={projects() ?? []}
          threads={allThreads()}
          statuses={statuses()}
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
            const res = await createProject(input);
            if (isFailure(res)) throw new Error("Could not create project.");
          }}
        />
      </Region.Sidebar>

      <Region.Header>
        <Show when={currentThread()}>
          {(thread) => (
            <div class="flex min-w-0 flex-1 items-center justify-between gap-2">
              <Show when={parentThread()}>
                {(parent) => (
                  <button
                    type="button"
                    onClick={() => activeCodeThread.set(parent()._id)}
                    class="inline-flex h-6 shrink-0 items-center gap-1 rounded-sm border border-edge-soft surface-chip px-2 text-label text-ink-2 transition-colors hover:text-ink"
                  >
                    <Icon path={ARROW_LEFT} size={12} />
                    <span class="max-w-[80px] truncate">{parent().title}</span>
                  </button>
                )}
              </Show>
              <ThreadHeader
                surface="code"
                hideFolder
                thread={thread()}
                parentTitle={parentThread()?.title}
                archiveLabel={parentThread() ? null : thread().archived ? "Reopen" : "Settle"}
              />
            </div>
          )}
        </Show>
      </Region.Header>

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
                      onDraft={(value) => setDraft(proj().id, value)}
                      onSend={() => void startInProject(draft())}
                    />
                  </div>
                </div>
              )}
            </Show>
          }
        >
          {(thread) => (
            <Show keyed when={caller.data()?.user.id}>
              {(memberId) => {
                const drafts = createChatState(memberId);
                return (
                  <Show keyed when={thread()._id}>
                    {(threadId) => (
                      <OpenThread client={client} drafts={drafts} threadId={threadId}
                        folder={thread().folder} currentUserName={caller.data()?.user.name} />
                    )}
                  </Show>
                );
              }}
            </Show>
          )}
        </Show>
      </section>
    </>
  );
});
