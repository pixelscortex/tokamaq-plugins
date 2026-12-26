import { For, Show, createEffect, createSignal } from "solid-js";
import type { JSX } from "@solidjs/web";
import { isFailure, type ArgsOf } from "@tokamaq/sdk";
import { useClient } from "@tokamaq/sdk/client";
import { useRouter } from "@tokamaq/runtime/router";
import { Button, Icon, Input, Row, icons } from "@tokamaq/ui";
import { parseRemote } from "../../shared/remote";
import { problemText } from "../lib/problem";
import { remoteOf } from "../lib/repositories";
import { api } from "../../server/_generated/api";
import { basenameOf, type SavedProject } from "../../shared/project-groups";
import { onRunner } from "../lib/runner";
import { BranchSelect } from "./branch-select";
import { Segments, workspaceOptions } from "./segments";

export type ProjectPatch = Omit<ArgsOf<(typeof api)["project-settings"]["update"]>, "projectId">;

/** One project's page: its name, repositories, how its threads work, and removing it. */
export function ProjectSettings(props: {
  readonly project: SavedProject;
  readonly onUpdate: (patch: ProjectPatch) => Promise<void>;
  readonly onAddRepository: () => void;
  /** Replaces the person's folder with Tokamaq's copy of its remote. */
  readonly onUseRemote: (path: string, remote: string) => Promise<void>;
  readonly onRemove: () => void;
}): JSX.Element {
  const client = useClient();
  const router = useRouter();
  const [problem, setProblem] = createSignal<string>();
  const [remotes, setRemotes] = createSignal<Readonly<Record<string, string | undefined>>>({}, { ownedWrite: true });
  const [switching, setSwitching] = createSignal<string>();
  const [place, setPlace] = createSignal<string>();
  void onRunner(client, () => client.action(api.worktrees.place, {})).then((found) => {
    if (!isFailure(found)) setPlace(found.folder);
  }, () => {});
  const [defaults, setDefaults] = createSignal<Readonly<Record<string, string | null>>>({}, { ownedWrite: true });
  const options = (repo: string) => props.project.repoOptions?.find((item) => item.path === repo);

  createEffect(
    () => props.project.repos.join("\n"),
    (key) => {
      let active = true;
      for (const repo of key.split("\n")) {
        void onRunner(client, () => client.action(api.worktrees.inspect, { folder: repo })).then((found) => {
          if (!active || isFailure(found)) return;
          setDefaults((all) => ({ ...all, [repo]: found?.defaultRef ?? null }));
          setRemotes((all) => ({ ...all, [repo]: found?.remote }));
        }, () => {});
      }
      return () => { active = false; };
    },
  );

  async function save(patch: ProjectPatch) {
    setProblem(undefined);
    try {
      await props.onUpdate(patch);
      return true;
    } catch (cause) {
      setProblem(problemText(cause, "Could not save the project."));
      return false;
    }
  }

  async function useRemote(repo: string, remote: string) {
    setProblem(undefined);
    setSwitching(repo);
    try {
      await props.onUseRemote(repo, remote);
    } catch (cause) {
      setProblem(problemText(cause, "Could not switch to the remote."));
    } finally {
      setSwitching(undefined);
    }
  }

  return (
    <div class="min-h-0 flex-1 overflow-y-auto">
      <div class="mx-auto flex w-full max-w-project flex-col gap-10 px-6 py-12">
        <Show when={problem()}>{(message) => <p role="alert" class="text-label text-removed">{message()}</p>}</Show>

        <label class="flex flex-col gap-2">
          <span class="text-read font-semibold text-ink">Name</span>
          <SavedInput label="Project name" class="w-command" value={props.project.name} required onSave={(name) => save({ name })} />
        </label>

        <section aria-label="Repositories" class="flex flex-col gap-3">
          <h2 class="text-read font-semibold text-ink">Repositories</h2>
          <div aria-hidden="true" class="flex gap-4 text-label text-ink-3">
            <span class="flex-1">Repository</span>
            <span class="w-command ps-3">Run after creating a worktree</span>
            <span class="w-base-branch ps-3">Start from</span>
            <span class="w-8" />
          </div>
          <ul class="flex flex-col">
            <For each={props.project.repos}>
              {(repo) => (
                <li class="flex h-16 items-center gap-4">
                  <div class="flex min-w-0 flex-1 flex-col">
                    <span class="truncate text-row text-ink">{basenameOf(repo)}</span>
                    <Show when={remoteOf(props.project, repo)} fallback={
                      <span class="flex min-w-0 items-center gap-2">
                        <span title={repo} class="min-w-0 truncate font-mono text-data text-ink-3">{repo}</span>
                        <Show when={remotes()[repo]}>
                          {(remote) => (
                            <Button variant="ghost" size="sm" disabled={switching() !== undefined}
                              onClick={() => void useRemote(repo, remote())}>
                              <span aria-hidden="true">{switching() === repo ? "Getting it…" : "Use remote"}</span>
                              <span class="sr-only">{`Use remote ${parseRemote(remote())?.label ?? ""} instead of this folder`}</span>
                            </Button>
                          )}
                        </Show>
                      </span>
                    }>
                      {(remote) => (
                        <span title={`${remote().url}\nTokamaq’s copy: ${repo}`} class="truncate font-mono text-data text-ink-3">{remote().label}</span>
                      )}
                    </Show>
                  </div>
                  <Show when={defaults()[repo] !== null} fallback={
                    <span class="flex-1 text-label text-ink-3">No Git repository, so threads use this folder</span>
                  }>
                    <SavedInput mono label={`Setup command for ${basenameOf(repo)}`} class="w-command" placeholder="No command"
                      value={options(repo)?.setup ?? ""} onSave={(setup) => save({ repo: { path: repo, setup } })} />
                    <span class="flex w-base-branch shrink-0 justify-start">
                      <BranchSelect repo={basenameOf(repo)} path={repo} value={options(repo)?.baseRef ?? defaults()[repo] ?? ""}
                        onChange={(baseRef) => void save({ repo: { path: repo, baseRef } })} />
                    </span>
                  </Show>
                  <Button variant="ghost" icon={icons.close} label={`Remove ${basenameOf(repo)} from the project`}
                    disabled={props.project.repos.length === 1}
                    onClick={() => void save({ repos: props.project.repos.filter((other) => other !== repo) })} />
                </li>
              )}
            </For>
          </ul>
          <Row as="button" class="-ms-2" lead={<Icon path={icons.add} />} onClick={props.onAddRepository}>Add repository…</Row>
        </section>

        <section aria-label="Threads" class="flex flex-col gap-3">
          <h2 class="text-read font-semibold text-ink">Threads</h2>
          <Show when={props.project.repos.some((repo) => !remoteOf(props.project, repo))}>
            <Setting title="New threads work in" note="You can still change this for each thread">
              <Segments label="New threads work in" value={props.project.workspace ?? "worktrees"} options={workspaceOptions}
                onChange={(workspace) => void save({ workspace })} />
            </Setting>
          </Show>
          <Show when={place()}>
            {(folder) => (
              <Setting title="Stored in" note={folder()}>
                <Button onClick={() => router.navigate("/p/settings?plugin=code")}>Change folder…</Button>
              </Setting>
            )}
          </Show>
          <Setting title="Branch names" note="A rule for the agent that names the branch">
            <SavedInput label="Branch name rule" class="w-command" placeholder="fix/short-name" value={props.project.branchNames ?? ""}
              onSave={(branchNames) => save({ branchNames })} />
          </Setting>
          <Setting title="Run before removing worktrees" note="If it fails, the worktrees stay">
            <SavedInput mono label="Cleanup command" class="w-command" placeholder="No command" value={props.project.cleanup ?? ""}
              onSave={(cleanup) => save({ cleanup })} />
          </Setting>
          <p class="text-label text-ink-3">Changes apply to new threads. Running ones keep what they started with.</p>
        </section>

        <Setting title="Remove project" note="Your folders and conversations stay">
          <Button onClick={props.onRemove}>Remove project…</Button>
        </Setting>
      </div>
    </div>
  );
}

function Setting(props: { readonly title: string; readonly note: string; readonly children: JSX.Element }): JSX.Element {
  return (
    <div class="flex min-h-12 flex-wrap items-center gap-x-6 gap-y-2">
      <div class="flex min-w-0 flex-1 flex-col">
        <span class="text-row text-ink">{props.title}</span>
        <span class="text-label text-ink-3">{props.note}</span>
      </div>
      {props.children}
    </div>
  );
}

/** Saves when the person leaves the field or presses Enter; Escape puts the saved text back. */
export function SavedInput(props: {
  readonly label: string;
  readonly value: string;
  readonly class?: string;
  readonly mono?: boolean;
  readonly required?: boolean;
  readonly placeholder?: string;
  readonly onSave: (value: string) => Promise<boolean>;
}): JSX.Element {
  const [edited, setEdited] = createSignal<string>();
  async function commit() {
    const next = edited()?.trim();
    if (next === undefined || next === props.value || (props.required && !next)) return void setEdited(undefined);
    if (await props.onSave(next)) setEdited(undefined);
  }
  return (
    <Input aria-label={props.label} class={props.class} mono={props.mono} placeholder={props.placeholder}
      value={edited() ?? props.value}
      onInput={(event) => setEdited(event.currentTarget.value)}
      onBlur={() => void commit()}
      onKeyDown={(event) => {
        if (event.isComposing) return;
        if (event.key === "Enter") { event.preventDefault(); event.currentTarget.blur(); }
        if (event.key === "Escape") setEdited(undefined);
      }} />
  );
}
