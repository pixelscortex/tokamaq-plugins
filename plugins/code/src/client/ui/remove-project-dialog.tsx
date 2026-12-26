import { Show, createSignal } from "solid-js";
import type { JSX } from "@solidjs/web";
import { Button, Dialog } from "@tokamaq/ui";
import type { SavedProject } from "../../shared/project-groups";
import { problemText } from "../lib/problem";

/** Confirms removing a project; nothing on disk and no conversation goes with it. */
export function RemoveProjectDialog(props: {
  readonly project: SavedProject | undefined;
  readonly onClose: () => void;
  readonly onRemove: (project: SavedProject) => Promise<void>;
}): JSX.Element {
  const [busy, setBusy] = createSignal(false);
  const [problem, setProblem] = createSignal<string>();
  async function remove() {
    const project = props.project;
    if (!project || busy()) return;
    setBusy(true);
    setProblem(undefined);
    try {
      await props.onRemove(project);
      props.onClose();
    } catch (cause) {
      setProblem(problemText(cause, "Could not remove the project."));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog.Root open={props.project !== undefined} onOpenChange={(open) => { if (!open && !busy()) props.onClose(); }}>
      <Dialog.Backdrop />
      <Dialog.Content>
        <Dialog.Title>Remove {props.project?.name}?</Dialog.Title>
        <Dialog.Description>
          Its settings are deleted. Your folders, worktrees and conversations stay, and its threads move to Unlinked project.
        </Dialog.Description>
        <Show when={problem()}>{(message) => <p role="alert" class="text-label text-removed">{message()}</p>}</Show>
        <div class="flex justify-end gap-2">
          <Dialog.Close variant="ghost" disabled={busy()}>Cancel</Dialog.Close>
          <Button variant="destructive" disabled={busy()} onClick={() => void remove()}>Remove project</Button>
        </div>
      </Dialog.Content>
    </Dialog.Root>
  );
}
