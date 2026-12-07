import { Show, createEffect, createSignal, onCleanup } from "solid-js";
import { isFailure, type ResultOf } from "@tokamaq/sdk";
import { useClient } from "@tokamaq/sdk/client";
import { Button, Input } from "@tokamaq/ui";
import { isDesktopWindow, onFolderStart, runnerFailureMessage, type EmptyProps } from "plugin:chat/client";
import { api } from "../../server/_generated/api";
import { onRunner } from "../lib/runner";
import { defaultWorktreeChoice, worktreeStarter, type WorktreeChoiceValue } from "../lib/worktree-start";

type Inspection = Extract<ResultOf<typeof api.worktrees.inspect>, { repoRoot: string }>;
const choices = new Map<string, WorktreeChoiceValue>();
const storageKey = (root: string) => `tokamaq.code.worktree:${root}`;

function remember(root: string, choice: WorktreeChoiceValue) {
  choices.set(root, choice);
  try {
    localStorage.setItem(storageKey(root), JSON.stringify(choice));
  } catch {
    // The preference still works this session when browser storage is disabled.
  }
}

function choiceFor(root: string): WorktreeChoiceValue {
  const cached = choices.get(root);
  if (cached) return cached;
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey(root)) ?? "null");
    if (typeof saved?.useWorktree === "boolean") {
      const choice = { useWorktree: saved.useWorktree, baseRef: typeof saved.baseRef === "string" ? saved.baseRef : undefined };
      choices.set(root, choice);
      return choice;
    }
  } catch {
    // An unavailable or malformed preference has the same default as a new repository.
  }
  return defaultWorktreeChoice;
}

export function WorktreeChoice(props: EmptyProps) {
  const client = useClient();
  const [repo, setRepo] = createSignal<Inspection | null>(null, { ownedWrite: true });
  const [choice, setChoice] = createSignal<WorktreeChoiceValue>(defaultWorktreeChoice, { ownedWrite: true });
  const [problem, setProblem] = createSignal<string | undefined>(undefined, { ownedWrite: true });
  const path = () => props.folder.kind === "chosen" ? props.folder.path : undefined;
  let inspection: { path: string; result: Promise<Inspection | null> } | undefined;

  function inspect(folder: string) {
    return onRunner(client, () => client.action(api.worktrees.inspect, { folder })).then((result) => {
      if (!isFailure(result)) return result;
      if (result.kind === "noMachine" && !isDesktopWindow()) return null;
      throw new Error(runnerFailureMessage(result.kind, "Code", "The Runner couldn’t check this repository."));
    });
  }

  createEffect(path, (folder) => {
    setRepo(null);
    setProblem(undefined);
    if (!folder) return;
    let active = true;
    const result = inspect(folder);
    inspection = { path: folder, result };
    void result.then((found) => {
      if (!active || !found) return;
      setChoice(choiceFor(found.repoRoot));
      setRepo(found);
    }, (cause) => {
      if (active) setProblem(cause instanceof Error ? cause.message : String(cause));
      if (inspection?.result === result) inspection = undefined;
    });
    return () => { active = false; };
  });

  onCleanup(onFolderStart(worktreeStarter(client, async (folder) => {
    if (folder !== path()) return null;
    const found = await (inspection?.path === folder ? inspection.result : inspect(folder));
    return found ? choiceFor(found.repoRoot) : null;
  }, (kind) => runnerFailureMessage(kind, "Code", "The Runner couldn’t create this worktree."))));

  function change(update: Partial<WorktreeChoiceValue>) {
    const root = repo()?.repoRoot;
    if (!root) return;
    const next = { ...choice(), ...update };
    remember(root, next);
    setChoice(next);
  }
  return (
    <>
      <Show when={problem()}><p role="alert" class="text-row text-ink-2">{problem()}</p></Show>
      <Show when={repo()} keyed>
        {(found) => (
          <div class="flex flex-col gap-2">
            <div class="flex flex-wrap gap-1" role="group" aria-label="Where this thread works">
              <Button variant={choice().useWorktree ? "outline" : "ghost"} aria-pressed={choice().useWorktree ? "true" : "false"} onClick={() => change({ useWorktree: true })}>
                New worktree
              </Button>
              <Button variant={choice().useWorktree ? "ghost" : "outline"} aria-pressed={choice().useWorktree ? "false" : "true"} onClick={() => change({ useWorktree: false })}>
                Use this folder directly
              </Button>
            </div>
            <Show when={choice().useWorktree}>
              <label class="flex flex-col gap-1 text-label text-ink-2">
                Base branch
                <Input mono placeholder={found.baseRef} value={choice().baseRef ?? ""} onInput={(event) => change({ baseRef: event.currentTarget.value })} />
              </label>
              <Show when={found.dirty}>
                <p class="break-words text-label text-ink-2">{found.dirty} {found.dirty === 1 ? "uncommitted change stays" : "uncommitted changes stay"} in {found.repoRoot}.</p>
              </Show>
            </Show>
          </div>
        )}
      </Show>
    </>
  );
}
