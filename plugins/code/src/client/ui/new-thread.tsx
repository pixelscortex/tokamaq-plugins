import { For, Show, createEffect, createSignal } from "solid-js";
import type { JSX } from "@solidjs/web";
import { isFailure } from "@tokamaq/sdk";
import { useClient } from "@tokamaq/sdk/client";
import { Icon, Row, icons } from "@tokamaq/ui";
import { remoteOf } from "../lib/repositories";
import { Composer, type Thread } from "plugin:chat/client";
import { api } from "../../server/_generated/api";
import { basenameOf, normalizePath, type ProjectGroup, type SavedProject } from "../../shared/project-groups";
import { checkedIcon, uncheckedIcon } from "../lib/icons";
import { initialRepos, type RepoChoice, type Workspace } from "../lib/project-thread";
import { onRunner } from "../lib/runner";
import { BranchSelect } from "./branch-select";
import { Segments, workspaceOptions } from "./segments";

type Inspected = { readonly git: false } | { readonly git: true; readonly dirty: number; readonly defaultRef: string; readonly branch: string };

/** The form behind a project's "+": the message, which repositories it needs, and where it works. */
export function NewThread(props: {
  readonly group: ProjectGroup<Thread>;
  readonly project: SavedProject | undefined;
  readonly draft: string;
  /** What Send is doing now; empty while it is not. */
  readonly step: string | undefined;
  readonly error: string | undefined;
  readonly onDraft: (text: string) => void;
  readonly onSend: (choice: { workspace: Workspace; repos: RepoChoice[] }) => void;
  readonly onAddRepository: () => void;
}): JSX.Element {
  const client = useClient();
  const repos = () => props.project?.repos.map(normalizePath) ?? props.group.repos;
  const [chosen, setChosen] = createSignal<readonly string[]>(
    props.project ? initialRepos(props.project).map(normalizePath) : [...props.group.repos]);
  const [picked, setWorkspace] = createSignal<Workspace>(props.project?.workspace ?? "worktrees");
  // Nobody works in Tokamaq's own copies, so a thread with one gets worktrees.
  const isolated = () => chosen().some((path) => remoteOf(props.project, path));
  const workspace = (): Workspace => isolated() ? "worktrees" : picked();
  const [bases, setBases] = createSignal<Readonly<Record<string, string>>>({});
  const [inspected, setInspected] = createSignal<Readonly<Record<string, Inspected>>>({}, { ownedWrite: true });
  const [problem, setProblem] = createSignal<string>();
  const busy = () => props.step !== undefined;

  createEffect(
    () => repos().join("\n"),
    (key) => {
      let active = true;
      for (const path of key.split("\n")) {
        void onRunner(client, () => client.action(api.worktrees.inspect, { folder: path })).then((found) => {
          if (!active || isFailure(found)) return;
          setInspected((all) => ({
            ...all, [path]: found ? { git: true, dirty: found.dirty, defaultRef: found.defaultRef, branch: found.baseRef } : { git: false },
          }));
        }, () => {});
      }
      return () => { active = false; };
    },
  );

  const baseOf = (path: string) => {
    const found = inspected()[path];
    return bases()[path] ?? props.project?.repoOptions?.find((item) => normalizePath(item.path) === path)?.baseRef ??
      (found?.git ? found.defaultRef : "");
  };
  const note = (path: string) => {
    if (!chosen().includes(path)) return "Not used in this thread";
    const found = inspected()[path];
    if (!found) return "";
    if (!found.git) return "No Git repository, so it is used where it is";
    const remote = remoteOf(props.project, path);
    if (remote) return remote.label;
    if (workspace() === "original") return `Works on ${found.branch} in your folder`;
    return found.dirty ? `${found.dirty} uncommitted ${found.dirty === 1 ? "change stays" : "changes stay"} in your folder` : "";
  };
  const toggle = (path: string) => setChosen((list) =>
    list.includes(path) ? list.filter((other) => other !== path) : repos().filter((other) => other === path || list.includes(other)));

  // A repository added while this form is open is meant for this thread.
  createEffect(repos, (list, before) => {
    const added = before ? list.filter((path) => !before.includes(path)) : [];
    if (added.length) setChosen((all) => [...all.filter((path) => list.includes(path)), ...added.filter((path) => !all.includes(path))]);
  });

  function send() {
    if (busy() || !props.draft.trim()) return;
    if (!chosen().length) return void setProblem("Choose at least one repository.");
    setProblem(undefined);
    props.onSend({
      workspace: workspace(),
      repos: chosen().map((path) => ({ path, ...(bases()[path] && { baseRef: bases()[path] }) })),
    });
  }

  return (
    <div class="flex min-h-0 flex-1 flex-col items-center justify-center gap-6 overflow-y-auto p-12">
      <div class="flex w-full max-w-thread flex-col gap-6">
        <h2 class="px-5 text-row font-medium text-ink">New thread in {props.group.name}</h2>
        <Composer
          threadId={undefined}
          folder={chosen()[0] ? { kind: "chosen", path: chosen()[0]! } : undefined}
          draft={props.draft}
          sending={busy()}
          onDraft={props.onDraft}
          onSend={send}
        />
        <Show when={props.error ?? problem()}>
          {(message) => <p role="alert" class="px-5 text-label text-removed">{message()}</p>}
        </Show>
        <Show when={props.step}>{(step) => <p role="status" class="px-5 text-label text-ink-2">{step()}</p>}</Show>
        <section aria-label="Repositories" class={["flex flex-col gap-2 ps-3", busy() && "opacity-50"]} inert={busy()}>
          <div class="flex items-center justify-between gap-4 ps-2">
            <h3 class="text-label font-normal text-ink-3">Repositories</h3>
            <Show when={!isolated()}>
              <Segments label="Where this thread works" value={workspace()} options={workspaceOptions} onChange={setWorkspace} />
            </Show>
          </div>
          <ul class="flex flex-col">
            <For each={repos()}>
              {(path) => (
                <li class="flex h-12 items-center gap-2">
                  <button type="button" role="checkbox" aria-checked={chosen().includes(path) ? "true" : "false"} title={path}
                    class="flex h-8 min-w-0 flex-1 cursor-pointer items-center gap-3 rounded-sm px-2 text-start hover:bg-hover focus-ring"
                    onClick={() => toggle(path)}>
                    <Icon path={chosen().includes(path) ? checkedIcon : uncheckedIcon}
                      class={chosen().includes(path) ? "shrink-0 text-ink" : "shrink-0 text-ink-3"} />
                    <span class={["shrink-0 text-row", chosen().includes(path) ? "text-ink" : "text-ink-3"]}>{basenameOf(path)}</span>
                    <span class="min-w-0 truncate text-label font-normal text-ink-3">{note(path)}</span>
                  </button>
                  <Show when={workspace() === "worktrees" && chosen().includes(path) && inspected()[path]?.git}>
                    <span class="flex shrink-0 items-center text-label text-ink-3">
                      from
                      <BranchSelect repo={basenameOf(path)} path={path} value={baseOf(path)}
                        onChange={(branch) => setBases((all) => ({ ...all, [path]: branch }))} />
                    </span>
                  </Show>
                </li>
              )}
            </For>
          </ul>
          <Show when={props.project}>
            <Row as="button" lead={<Icon path={icons.add} />} onClick={props.onAddRepository}>Add repository…</Row>
          </Show>
        </section>
      </div>
    </div>
  );
}
