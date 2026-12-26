import { For, Show, createSignal } from "solid-js";
import type { JSX } from "@solidjs/web";
import { Button, Dialog, Input, icons } from "@tokamaq/ui";
import { projectFolderPicker } from "plugin:chat/client";
import { basenameOf, normalizePath } from "../../shared/project-groups";

export interface NewProject {
  readonly name: string;
  readonly repos: string[];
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
  const picker = projectFolderPicker();

  function addRepo(raw: string) {
    const folder = normalizePath(raw);
    if (!folder) return;
    setRepos((list) => (list.includes(folder) ? list : [...list, folder]));
    if (!name().trim()) setName(basenameOf(folder));
    setPath("");
    setError(undefined);
  }

  async function browse() {
    const picked = await picker?.();
    if (picked) addRepo(picked);
  }

  async function submit(event: Event) {
    event.preventDefault();
    if (saving()) return;
    // A path still in the field counts: the person typed it and pressed Create.
    const folders = path().trim() ? [...new Set([...repos(), normalizePath(path())])] : repos();
    if (!name().trim()) return setError("Give the project a name.");
    if (!folders.length) return setError("Add at least one repository folder.");
    setError(undefined);
    setSaving(true);
    try {
      await props.onCreate({ name: name().trim(), repos: folders });
      props.onOpenChange(false);
      setName("");
      setRepos([]);
      setPath("");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not save the project.");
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
          A project groups one or more repositories. Its threads run with all of them attached.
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
                      <span class="shrink-0 text-row text-ink">{basenameOf(repo)}</span>
                      <span title={repo} class="min-w-0 flex-1 truncate text-data text-ink-3">
                        {repo}
                      </span>
                      <Button
                        variant="ghost"
                        size="sm"
                        icon={icons.close}
                        label={`Remove ${basenameOf(repo)}`}
                        onClick={() => setRepos((list) => list.filter((other) => other !== repo))}
                      />
                    </li>
                  )}
                </For>
              </ul>
            </Show>
            <div class="flex min-w-0 items-center gap-2">
              <Input
                mono
                class="min-w-0 flex-1"
                aria-label="Repository folder"
                value={path()}
                placeholder="Paste a folder path"
                onInput={(event) => setPath(event.currentTarget.value)}
                onKeyDown={(event) => {
                  if (event.key !== "Enter" || !path().trim()) return;
                  event.preventDefault();
                  addRepo(path());
                }}
              />
              <Show when={picker}>
                <Button onClick={() => void browse()}>Choose folder…</Button>
              </Show>
            </div>
          </div>

          <Show when={error()}>
            {(message) => (
              <p role="alert" class="text-label text-removed">
                {message()}
              </p>
            )}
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
