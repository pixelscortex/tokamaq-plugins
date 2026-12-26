import { For, Show, createSignal } from "solid-js";
import type { JSX } from "@solidjs/web";
import { Button, Dialog, Input, icons } from "@tokamaq/ui";
import { parseRepository } from "../../shared/remote";
import { problemText } from "../lib/problem";
import { repositoryName } from "../lib/repositories";
import { RepositoryField } from "./repository-field";

export interface NewProject {
  readonly name: string;
  /** As typed: `owner/repo`, a Git address or a folder. */
  readonly repositories: string[];
}

/** Names a project and picks its repositories. */
export function NewProjectDialog(props: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onCreate: (input: NewProject) => Promise<void>;
}): JSX.Element {
  const [name, setName] = createSignal("");
  const [repos, setRepos] = createSignal<string[]>([]);
  const [path, setPath] = createSignal("");
  const [error, setError] = createSignal<string>();
  const [saving, setSaving] = createSignal(false);

  function addRepo(raw: string): string[] | undefined {
    const entry = parseRepository(raw);
    if (entry.kind === "problem") return void setError(entry.problem);
    const value = raw.trim();
    const { name: found, detail } = repositoryName(value);
    const next = repos().some((other) => repositoryName(other).detail === detail) ? repos() : [...repos(), value];
    setRepos(next);
    if (!name().trim()) setName(found);
    setPath("");
    setError(undefined);
    return next;
  }

  async function submit(event: Event) {
    event.preventDefault();
    if (saving()) return;
    // A repository still in the field counts: the person typed it and pressed Create.
    const typed = path().trim();
    const repositories = typed ? addRepo(typed) : repos();
    if (!repositories) return;
    if (!repositories.length) return setError("Add at least one repository.");
    const title = name().trim() || (typed && repositoryName(typed).name);
    if (!title) return setError("Give the project a name.");
    setError(undefined);
    setSaving(true);
    try {
      await props.onCreate({ name: title, repositories });
      props.onOpenChange(false);
      setName("");
      setRepos([]);
      setPath("");
    } catch (cause) {
      setError(problemText(cause, "Could not save the project."));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog.Root open={props.open} onOpenChange={props.onOpenChange}>
      <Dialog.Backdrop />
      <Dialog.Content>
        <Dialog.Title>New project</Dialog.Title>
        <Dialog.Description>
          A project groups one or more repositories. Tokamaq keeps its own copy of each and starts threads from the latest code.
        </Dialog.Description>
        <form onSubmit={(event) => void submit(event)} class="flex flex-col gap-4">
          <label class="flex flex-col gap-1">
            <span class="text-label text-ink-2">Name</span>
            <Input value={name()} placeholder="Tokamaq" onInput={(event) => setName(event.currentTarget.value)} />
          </label>

          <div class="flex flex-col gap-1">
            <span class="text-label text-ink-2">Repositories</span>
            <Show when={repos().length > 0}>
              <ul aria-label="Repositories in this project" class="flex flex-col">
                <For each={repos()}>
                  {(repo) => (
                    <li class="flex h-8 items-center gap-2 ps-3 pe-1">
                      <span class="shrink-0 text-row text-ink">{repositoryName(repo).name}</span>
                      <span title={repo} class="min-w-0 flex-1 truncate text-data text-ink-3">
                        {repositoryName(repo).detail}
                      </span>
                      <Button
                        variant="ghost"
                        size="sm"
                        icon={icons.close}
                        label={`Remove ${repositoryName(repo).name}`}
                        onClick={() => setRepos((list) => list.filter((other) => other !== repo))}
                      />
                    </li>
                  )}
                </For>
              </ul>
            </Show>
            <RepositoryField value={path()} disabled={saving()} onInput={setPath} onPick={addRepo} />
          </div>

          <Show when={error()}>
            {(message) => (
              <p role="alert" class="text-label text-removed">
                {message()}
              </p>
            )}
          </Show>

          <Show when={saving()}>
            <p role="status" class="text-label text-ink-2">Getting the repositories…</p>
          </Show>

          <div class="flex justify-end gap-2">
            <Dialog.Close variant="ghost" type="button">
              Cancel
            </Dialog.Close>
            <Button variant="primary" type="submit" disabled={saving()}>
              Create project
            </Button>
          </div>
        </form>
      </Dialog.Content>
    </Dialog.Root>
  );
}
