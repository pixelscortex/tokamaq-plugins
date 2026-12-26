import { Show, createEffect, createMemo, createSignal } from "solid-js";
import { authCaller, createApi, isFailure, type FunctionReference, type Id } from "@tokamaq/sdk";
import { Region, state, useClient, usePageTitle, useQuery, useMutation, view } from "@tokamaq/sdk/client";
import { Icon } from "@tokamaq/ui";
import {
  OpenThread,
  ThreadHeader,
  createChatState,
  showNotice,
  announceSent,
  onShowThread,
  projectFolderPicker,
  runnerFailureMessage,
  useThreadList,
  type Thread,
} from "plugin:chat/client";
import { api } from "../../server/_generated/api";
import { groupCodeThreads, normalizePath, type ProjectGroup, type SavedProject } from "../../shared/project-groups";
import { useAgentStatuses } from "../lib/agent-status";
import { startProjectThread, type RepoChoice, type Workspace } from "../lib/project-thread";
import { openReview } from "../lib/changes";
import { problemText } from "../lib/problem";
import { CodeSidebar } from "../ui/code-sidebar";
import { NewThread } from "../ui/new-thread";
import { ProjectSettings, type ProjectPatch } from "../ui/project-settings";
import { RemoveProjectDialog } from "../ui/remove-project-dialog";

const CODE_TAB_ICON =
  "M24 12L18.3431 17.6569L16.9289 16.2426L21.1716 12L16.9289 7.75736L18.3431 6.34315L24 12ZM2.82843 12L7.07107 16.2426L5.65685 17.6569L0 12L5.65685 6.34315L7.07107 7.75736L2.82843 12ZM9.78845 21H7.66009L14.2116 3H16.3399L9.78845 21Z";

const ARROW_LEFT =
  "M7.82843 10.9999H20V12.9999H7.82843L13.1924 18.3638L11.7782 19.778L4 11.9999L11.7782 4.22168L13.1924 5.63589L7.82843 10.9999Z";

const chat = createApi<{
  threads: { setArchived: FunctionReference<"mutation", { threadId: Id<"threads">; archived: boolean }, null> };
}>("chat", ["threads:setArchived"]);

const activeCodeThread = state<Id<"threads"> | undefined>(undefined);

export const Code = view({ route: "/", title: "Code", icon: CODE_TAB_ICON }, () => {
  const client = useClient();
  const caller = useQuery(client, authCaller, () => ({}));
  const threads = useThreadList(() => caller.data());
  const projects = useQuery(api.projects.list);
  const createProject = useMutation(api.projects.create);
  const removeProject = useMutation(api.projects.remove);
  const [projectDrafts, setProjectDrafts] = createSignal<Record<string, string>>({});
  const draft = () => projectDrafts()[newProject()?.id ?? ""] ?? "";
  const setDraft = (id: string, value: string) => setProjectDrafts((all) => ({ ...all, [id]: value }));
  const [step, setStep] = createSignal<string>();
  const sending = () => step() !== undefined;
  const [settingsFor, setSettingsFor] = createSignal<string>();
  const [removing, setRemoving] = createSignal<string>();
  const saved = (id: string | undefined): SavedProject | undefined => projects()?.find((project) => project._id === id);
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
    () => [members(), activeCodeThread(), newProject() ?? settingsFor(), sending()] as const,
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
    open(threadId);
    return true;
  });

  function open(threadId: Id<"threads">) {
    setNewProject(undefined);
    setSettingsFor(undefined);
    setSendError(undefined);
    activeCodeThread.set(threadId);
  }

  usePageTitle(() => currentThread()?.title ?? (saved(settingsFor()) ? `${saved(settingsFor())!.name} settings` : undefined) ?? (newProject() ? `New thread · ${newProject()!.name}` : "Code"));

  async function updateProject(projectId: string, patch: ProjectPatch) {
    const result = await client.action(api["project-settings"].update, { projectId: projectId as Id<"projects">, ...patch });
    if (isFailure(result)) throw new Error(runnerFailureMessage(result.kind, "Code", "The Runner couldn’t save this project."));
  }

  async function addRepository(projectId: string, path: string) {
    const project = saved(projectId);
    if (!project) throw new Error("This project no longer exists.");
    if (!project.repos.map(normalizePath).includes(normalizePath(path))) await updateProject(projectId, { repos: [...project.repos, path] });
  }

  async function pickRepository(projectId: string) {
    const picker = projectFolderPicker();
    // Without the desktop's folder dialog, the settings page has a field for the path.
    if (!picker) return openSettings(projectId);
    try {
      const picked = await picker();
      if (picked) await addRepository(projectId, picked);
    } catch (cause) {
      showNotice(problemText(cause, "Could not add the repository."));
    }
  }

  async function settle(threadId: Id<"threads">, archived: boolean) {
    try {
      await client.mutation(chat.threads.setArchived, { threadId, archived });
    } catch (cause) {
      showNotice(problemText(cause, archived ? "Could not settle this thread." : "Could not reopen this thread."));
    }
  }

  function openSettings(projectId: string) {
    setNewProject(undefined);
    activeCodeThread.set(undefined);
    setSettingsFor(projectId);
  }

  async function startInProject(text: string, choice: { workspace: Workspace; repos: RepoChoice[] }) {
    const proj = newProject();
    const trimmed = text.trim();
    if (!proj || !trimmed || sending()) return;
    setStep("Starting…");
    setSendError(undefined);
    try {
      const started = await startProjectThread(client, { text: trimmed, project: proj, ...choice, onStep: setStep });
      if (proj.savedId) void updateProject(proj.savedId, { lastRepos: choice.repos.map((repo) => repo.path) }).catch(() => {});
      if (projectDrafts()[proj.id] === text) setDraft(proj.id, "");
      if (newProject()?.id === proj.id) {
        open(started.threadId);
        openReview(started.threadId);
      }
      if (started.notice) showNotice(started.notice);
      if (!started.ready) return;
      announceSent({
        threadId: started.threadId,
        messageId: started.messageId,
        text: trimmed,
        folder: started.folder,
        first: true,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : "Could not start code thread.";
      if (newProject()) setSendError(message);
      else showNotice(message);
    } finally {
      setStep(undefined);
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
          onSelectThread={open}
          onSettle={(threadId, archived) => void settle(threadId, archived)}
          onAddRepository={(projectId) => void pickRepository(projectId)}
          onProjectSettings={openSettings}
          onRemoveProject={setRemoving}
          onNewThreadInProject={(group) => {
            setSettingsFor(undefined);
            activeCodeThread.set(undefined);
            setSendError(undefined);
            setNewProject(group);
          }}
          onCreateProject={async (input) => {
            const res = await createProject(input);
            if (isFailure(res)) throw new Error("Could not create project.");
          }}
        />
        <RemoveProjectDialog project={saved(removing())} onClose={() => setRemoving(undefined)} onRemove={async (project) => {
          await removeProject({ projectId: project._id as Id<"projects"> });
          if (settingsFor() === project._id) setSettingsFor(undefined);
          if (newProject()?.savedId === project._id) setNewProject(undefined);
        }} />
      </Region.Sidebar>

      <Region.Header>
        <Show when={!currentThread() && saved(settingsFor())}>
          <h1 class="truncate text-row font-medium text-ink">Project settings</h1>
        </Show>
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
                <Show when={saved(settingsFor())} keyed fallback={
                <div class="flex flex-1 flex-col items-center justify-center gap-2 p-12 text-center">
                  <Icon path={CODE_TAB_ICON} size={16} class="text-ink-3" />
                  <p class="text-row font-medium text-ink">Code workspace</p>
                  <p class="max-w-sm text-label text-ink-3">
                    Pick a thread from the sidebar or click + on a project to start a multi-repo coding thread.
                  </p>
                </div>
                }>
                  {(project) => (
                    <ProjectSettings project={saved(project._id) ?? project} onRemove={() => setRemoving(project._id)}
                      onUpdate={(patch) => updateProject(project._id, patch)} />
                  )}
                </Show>
              }
            >
              {(proj) => (
                <Show keyed when={proj().id}>
                  <NewThread
                    group={proj()}
                    project={saved(proj().savedId)}
                    draft={draft()}
                    step={step()}
                    error={sendError()}
                    onDraft={(value) => setDraft(proj().id, value)}
                    onSend={(choice) => void startInProject(draft(), choice)}
                    onAddRepository={(path) => addRepository(proj().savedId!, path)}
                  />
                </Show>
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
