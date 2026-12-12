import { For, Show, createMemo, createSignal } from "solid-js";
import type { JSX } from "@solidjs/web";
import type { Id } from "@tokamaq/sdk";
import { Button, Dialog, Icon, Input, ScrollArea, StatusIcon, icons } from "@tokamaq/ui";
import type { Thread } from "plugin:chat/client";
import {
  basenameOf,
  groupCodeThreads,
  type GroupedThread,
  type ProjectColor,
  type ProjectGroup,
  type SavedProject,
} from "../../shared/project-groups";

const BADGE_STYLE: Readonly<Record<ProjectColor, string>> = {
  purple: "border-[#7C7CFF]/40 bg-[#5B5BD6]/20 text-[#C4C4FF]",
  teal: "border-[#2DD4BF]/40 bg-[#14B8A6]/20 text-[#99F6E4]",
  blue: "border-[#60A5FA]/40 bg-[#3B82F6]/20 text-[#BFDBFE]",
  amber: "border-[#FBBF24]/40 bg-[#F59E0B]/20 text-[#FDE68A]",
  rose: "border-[#FB7185]/40 bg-[#F43F5E]/20 text-[#FECDD3]",
  green: "border-[#4ADE80]/40 bg-[#22C55E]/20 text-[#BBF7D0]",
};

const COLOR_OPTIONS: readonly ProjectColor[] = ["purple", "teal", "blue", "amber", "rose", "green"];

const HARNESS_GLYPH =
  "M12 2L14.5 9.5L22 12L14.5 14.5L12 22L9.5 14.5L2 12L9.5 9.5L12 2Z";

function formatAge(timestamp: number): string {
  const seconds = Math.max(0, Math.floor((Date.now() - timestamp) / 1000));
  if (seconds < 60) return "now";
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h`;
  return `${Math.floor(hours / 24)}d`;
}

function plural(n: number, singular: string): string {
  return `${n} ${n === 1 ? singular : `${singular}s`}`;
}

export interface CodeSidebarProps {
  readonly projects: readonly SavedProject[];
  readonly threads: readonly Thread[];
  readonly currentThreadId: Id<"threads"> | undefined;
  readonly onSelectThread: (threadId: Id<"threads">) => void;
  readonly onNewThreadInProject: (group: ProjectGroup<Thread>) => void;
  readonly onCreateProject: (input: {
    name: string;
    badge: string;
    color: ProjectColor;
    repos: string[];
  }) => Promise<void>;
}

/**
 * Projects-with-badges Code sidebar (Pb13 variant):
 * Two-level tree (Project -> Thread) with thin rounded tree connectors,
 * colored 2-letter project badges, inline `+` to prompt a project, and a
 * quiet second line on threads that spawned child agents (with hover popover).
 */
export function CodeSidebar(props: CodeSidebarProps): JSX.Element {
  const [folded, setFolded] = createSignal<ReadonlySet<string>>(new Set());
  const [hoveredParent, setHoveredParent] = createSignal<string>();
  const [creatingProject, setCreatingProject] = createSignal(false);
  const [projName, setProjName] = createSignal("");
  const [projBadge, setProjBadge] = createSignal("");
  const [projColor, setProjColor] = createSignal<ProjectColor>("purple");
  const [projRepos, setProjRepos] = createSignal<string[]>([]);
  const [projError, setProjError] = createSignal<string>();
  const [savingProj, setSavingProj] = createSignal(false);

  const grouped = createMemo(() => groupCodeThreads(props.projects, props.threads));

  function toggleFold(id: string) {
    setFolded((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  async function pickRepoForProject() {
    const picked = await window.tokamaqChooseProjectFolder?.();
    if (!picked) return;
    setProjRepos((prev) => (prev.includes(picked) ? prev : [...prev, picked]));
    if (!projName().trim()) setProjName(basenameOf(picked));
  }

  async function submitNewProject(event: Event) {
    event.preventDefault();
    if (savingProj()) return;
    setProjError(undefined);
    if (!projName().trim()) {
      setProjError("Enter a project name.");
      return;
    }
    if (!projRepos().length) {
      setProjError("Add at least one repository folder.");
      return;
    }
    setSavingProj(true);
    try {
      await props.onCreateProject({
        name: projName().trim(),
        badge: projBadge().trim(),
        color: projColor(),
        repos: projRepos(),
      });
      setCreatingProject(false);
      setProjName("");
      setProjBadge("");
      setProjRepos([]);
    } catch (err) {
      setProjError(err instanceof Error ? err.message : "Could not save project.");
    } finally {
      setSavingProj(false);
    }
  }

  return (
    <nav aria-label="Code projects" class="flex min-h-0 flex-1 flex-col gap-3">
      <div class="flex items-center justify-between px-1">
        <span class="text-label text-ink-3">Projects</span>
        <Button
          variant="ghost"
          size="sm"
          icon={icons.add}
          label="New project"
          onClick={() => {
            setProjError(undefined);
            setCreatingProject(true);
          }}
        />
      </div>

      <ScrollArea class="min-h-0 flex-1">
        <div class="flex flex-col gap-4 pe-1">
          <For each={grouped().groups} keyed={(g) => g.id}>
            {(group) => {
              const isFolded = () => folded().has(group().id);
              return (
                <section data-part="project-group" class="flex flex-col">
                  <div class="group/proj flex h-8 items-center gap-2 rounded-sm px-1 hover:bg-hover">
                    <button
                      type="button"
                      aria-expanded={isFolded() ? "false" : "true"}
                      onClick={() => toggleFold(group().id)}
                      class="flex min-w-0 flex-1 items-center gap-2 text-left"
                    >
                      <span
                        class={`flex h-5 w-5 shrink-0 items-center justify-center rounded-sm border font-mono text-[10px] font-semibold leading-none ${BADGE_STYLE[group().color]}`}
                      >
                        {group().badge}
                      </span>
                      <span class="truncate text-row font-medium text-ink">{group().name}</span>
                      <span class="shrink-0 text-label text-ink-3">
                        {isFolded()
                          ? `${plural(group().repos.length, "repo")} · ${plural(group().threads.length, "thread")}`
                          : plural(group().repos.length, "repo")}
                      </span>
                    </button>
                    <Button
                      variant="ghost"
                      size="sm"
                      icon={icons.add}
                      label={`New thread in ${group().name}`}
                      onClick={() => props.onNewThreadInProject(group())}
                    />
                  </div>

                  <Show when={!isFolded() && group().threads.length > 0}>
                    <div class="flex flex-col">
                      <For each={group().threads} keyed={(item) => item.thread._id}>
                        {(item, index) => {
                          const entry = item();
                          const isLast = () => index() === group().threads.length - 1;
                          return (
                            <CodeThreadRow
                              entry={entry}
                              isLast={isLast()}
                              selected={props.currentThreadId === entry.thread._id}
                              activeChildId={props.currentThreadId}
                              popoverOpen={hoveredParent() === entry.thread._id}
                              onHoverAgents={(open) =>
                                setHoveredParent(open ? entry.thread._id : undefined)
                              }
                              onSelect={props.onSelectThread}
                            />
                          );
                        }}
                      </For>
                    </div>
                  </Show>
                </section>
              );
            }}
          </For>

          <Show when={grouped().groups.length === 0}>
            <div class="flex flex-col gap-2 rounded-sm border border-edge-soft surface-tray p-3">
              <p class="text-row text-ink-2">No code projects yet.</p>
              <p class="text-label text-ink-3">
                Create a project with one or more repositories, or start a thread with a folder in Chat.
              </p>
            </div>
          </Show>
        </div>
      </ScrollArea>

      <Show when={grouped().chatOnlyCount > 0}>
        <p class="px-2 py-1 text-label text-ink-3">
          {plural(grouped().chatOnlyCount, "thread")} without a project stay in Chat
        </p>
      </Show>

      <Dialog.Root open={creatingProject()} onOpenChange={setCreatingProject}>
        <Dialog.Backdrop />
        <Dialog.Content>
          <Dialog.Title>New project</Dialog.Title>
          <Dialog.Description>
            Group one or more repositories under a single project badge.
          </Dialog.Description>
          <form onSubmit={(e) => void submitNewProject(e)} class="flex flex-col gap-3">
            <div class="flex min-w-0 gap-2">
              <div class="flex min-w-0 flex-1 flex-col gap-1">
                <label class="text-label text-ink-2">Name</label>
                <Input
                  class="w-full min-w-0"
                  value={projName()}
                  placeholder="Tokamaq"
                  onInput={(e) => setProjName(e.currentTarget.value)}
                />
              </div>
              <div class="flex w-[72px] shrink-0 flex-col gap-1">
                <label class="text-label text-ink-2">Badge</label>
                <Input
                  class="w-full min-w-0 text-center font-mono"
                  value={projBadge()}
                  maxlength={2}
                  placeholder="TK"
                  onInput={(e) => setProjBadge(e.currentTarget.value.toUpperCase())}
                />
              </div>
            </div>

            <div class="flex flex-col gap-1">
              <label class="text-label text-ink-2">Color</label>
              <div class="flex items-center gap-2">
                <For each={COLOR_OPTIONS}>
                  {(c) => (
                    <button
                      type="button"
                      aria-label={`Color ${c}`}
                      onClick={() => setProjColor(c)}
                      class={`flex h-6 w-6 items-center justify-center rounded-sm border font-mono text-[10px] font-semibold ${BADGE_STYLE[c]} ${projColor() === c ? "ring-1 ring-ink" : "opacity-60 hover:opacity-100"}`}
                    >
                      {(projBadge() || projName().slice(0, 2) || "TK").toUpperCase()}
                    </button>
                  )}
                </For>
              </div>
            </div>

            <div class="flex flex-col gap-2">
              <div class="flex items-center justify-between">
                <label class="text-label text-ink-2">Repositories</label>
                <Button variant="outline" size="sm" icon={icons.add} onClick={() => void pickRepoForProject()}>
                  Add folder
                </Button>
              </div>
              <Show when={projRepos().length > 0}>
                <div class="flex flex-col gap-1 rounded-sm border border-edge-soft surface-tray p-2">
                  <For each={projRepos()}>
                    {(repo) => (
                      <div class="flex items-center justify-between gap-2 text-data text-ink-2">
                        <span class="truncate">{repo}</span>
                        <button
                          type="button"
                          aria-label={`Remove ${repo}`}
                          onClick={() => setProjRepos((prev) => prev.filter((r) => r !== repo))}
                          class="text-ink-3 hover:text-ink"
                        >
                          ×
                        </button>
                      </div>
                    )}
                  </For>
                </div>
              </Show>
            </div>

            <Show when={projError()}>
              {(msg) => <p role="alert" class="text-label text-removed">{msg()}</p>}
            </Show>

            <div class="mt-2 flex justify-end gap-2">
              <Dialog.Close variant="ghost" type="button">Cancel</Dialog.Close>
              <Button variant="primary" type="submit" disabled={savingProj()}>
                Create project
              </Button>
            </div>
          </form>
        </Dialog.Content>
      </Dialog.Root>
    </nav>
  );
}

function CodeThreadRow(props: {
  readonly entry: GroupedThread<Thread>;
  readonly isLast: boolean;
  readonly selected: boolean;
  readonly activeChildId: Id<"threads"> | undefined;
  readonly popoverOpen: boolean;
  readonly onHoverAgents: (open: boolean) => void;
  readonly onSelect: (threadId: Id<"threads">) => void;
}): JSX.Element {
  const children = () => props.entry.children;
  const visibleChildren = () => children().slice(0, 5);
  const overflowCount = () => Math.max(0, children().length - 5);

  return (
    <div class="relative flex items-stretch ps-3">
      {/* Tree connector line dropping straight from the center of the project badge */}
      <div aria-hidden="true" class="relative w-3 shrink-0">
        <span
          class={
            props.isLast
              ? "absolute top-0 left-0 h-4 w-3 rounded-bl-sm border-b border-l border-edge"
              : "absolute top-0 bottom-0 left-0 border-l border-edge"
          }
        />
        <Show when={!props.isLast}>
          <span class="absolute top-4 left-0 h-px w-3 bg-edge" />
        </Show>
      </div>

      <div
        class={
          props.selected
            ? "flex min-w-0 flex-1 flex-col rounded-sm bg-selected px-2 py-1 text-ink"
            : "flex min-w-0 flex-1 flex-col rounded-sm px-2 py-1 text-ink-2 hover:bg-hover hover:text-ink"
        }
      >
        <button
          type="button"
          onClick={() => props.onSelect(props.entry.thread._id as Id<"threads">)}
          class="flex h-6 min-w-0 items-center gap-2 text-left"
        >
          <StatusIcon status="done" />
          <span class="min-w-0 flex-1 truncate text-row">{props.entry.thread.title}</span>
          <span class="shrink-0 text-data text-ink-3">{formatAge(props.entry.thread.updatedAt)}</span>
        </button>

        <Show when={children().length > 0}>
          <div
            class="relative mt-[2px] flex items-center gap-2 ps-5"
            onMouseEnter={() => props.onHoverAgents(true)}
            onMouseLeave={() => props.onHoverAgents(false)}
          >
            <div class="flex items-center gap-1 text-ink-3">
              <For each={visibleChildren()}>
                {() => <Icon path={HARNESS_GLYPH} size={12} class="text-ink-3" />}
              </For>
              <Show when={overflowCount() > 0}>
                <span class="font-mono text-[11px] text-ink-3">+{overflowCount()}</span>
              </Show>
            </div>
            <span class="truncate text-[11px] text-ink-3">
              {plural(children().length, "agent")}
            </span>

            <Show when={props.popoverOpen}>
              <div
                role="dialog"
                aria-label="Spawned agents"
                class="absolute top-0 left-full z-30 ms-2 flex w-[280px] flex-col gap-1 rounded-md border border-edge surface-card p-2 shadow-float"
              >
                <div class="px-2 py-1 text-label text-ink-3">
                  Spawned {plural(children().length, "agent")}
                </div>
                <For each={children()}>
                  {(child) => (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        props.onHoverAgents(false);
                        props.onSelect(child._id as Id<"threads">);
                      }}
                      class={
                        props.activeChildId === child._id
                          ? "flex h-8 items-center gap-2 rounded-sm bg-selected px-2 text-left text-row text-ink"
                          : "flex h-8 items-center gap-2 rounded-sm px-2 text-left text-row text-ink-2 hover:bg-hover hover:text-ink"
                      }
                    >
                      <Icon path={HARNESS_GLYPH} size={12} class="shrink-0 text-ink-3" />
                      <span class="min-w-0 flex-1 truncate">{child.title}</span>
                      <span class="shrink-0 text-data text-ink-3">{formatAge(child.updatedAt)}</span>
                    </button>
                  )}
                </For>
              </div>
            </Show>
          </div>
        </Show>
      </div>
    </div>
  );
}
