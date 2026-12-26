import { Show, createSignal } from "solid-js";
import type { JSX } from "@solidjs/web";
import { Button, Dialog } from "@tokamaq/ui";
import { problemText } from "../lib/problem";
import { repositoryName } from "../lib/repositories";
import { RepositoryField } from "./repository-field";

/** Adds one repository to a project. The dialog stays open while Tokamaq gets its copy. */
export function AddRepositoryDialog(props: {
  /** The project's name; nothing closes the dialog. */
  readonly project: string | undefined;
  readonly onClose: () => void;
  readonly onAdd: (repository: string) => Promise<void>;
}): JSX.Element {
  const [text, setText] = createSignal("");
  const [adding, setAdding] = createSignal<string>();
  const [problem, setProblem] = createSignal<string>();

  function close() {
    setText("");
    setProblem(undefined);
    props.onClose();
  }

  async function add(repository: string) {
    if (adding() || !repository.trim()) return;
    setText(repository);
    setProblem(undefined);
    setAdding(repositoryName(repository).detail);
    try {
      await props.onAdd(repository);
      close();
    } catch (cause) {
      setProblem(problemText(cause, "Could not add the repository."));
    } finally {
      setAdding(undefined);
    }
  }

  return (
    <Dialog.Root open={props.project !== undefined} onOpenChange={(open) => { if (!open && !adding()) close(); }}>
      <Dialog.Backdrop />
      <Dialog.Content>
        <Dialog.Title>Add a repository to {props.project}</Dialog.Title>
        <Dialog.Description>
          Tokamaq keeps its own copy and starts threads from the latest code on the server.
        </Dialog.Description>
        <form class="flex flex-col gap-4" onSubmit={(event) => { event.preventDefault(); void add(text()); }}>
          <RepositoryField value={text()} disabled={adding() !== undefined} onInput={setText} onPick={(value) => void add(value)} />
          <Show when={adding()}>{(name) => <p role="status" class="text-label text-ink-2">Getting {name()}…</p>}</Show>
          <Show when={problem()}>{(message) => <p role="alert" class="text-label text-removed">{message()}</p>}</Show>
          <div class="flex justify-end gap-2">
            <Dialog.Close variant="ghost" type="button" disabled={adding() !== undefined}>Cancel</Dialog.Close>
            <Button variant="primary" type="submit" disabled={adding() !== undefined || !text().trim()}>Add repository</Button>
          </div>
        </form>
      </Dialog.Content>
    </Dialog.Root>
  );
}
