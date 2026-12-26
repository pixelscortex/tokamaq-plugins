import { Show } from "solid-js";
import type { JSX } from "@solidjs/web";
import { Button, Input } from "@tokamaq/ui";
import { projectFolderPicker } from "plugin:chat/client";

/** Where a person names a repository: on a Git server, or a folder on this computer. */
export function RepositoryField(props: {
  readonly value: string;
  readonly disabled?: boolean;
  readonly onInput: (value: string) => void;
  /** Enter in the field, or a folder from the desktop's dialog. */
  readonly onPick: (value: string) => void;
}): JSX.Element {
  const picker = projectFolderPicker();
  return (
    <div class="flex min-w-0 items-center gap-2">
      <Input mono class="min-w-0 flex-1" aria-label="Repository" placeholder="owner/repo or a Git address"
        value={props.value} disabled={props.disabled}
        onInput={(event) => props.onInput(event.currentTarget.value)}
        onKeyDown={(event) => {
          if (event.key !== "Enter" || event.isComposing || !props.value.trim()) return;
          event.preventDefault();
          props.onPick(props.value);
        }} />
      <Show when={picker}>
        {(pick) => (
          <Button type="button" disabled={props.disabled}
            onClick={() => void pick()().then((picked) => { if (picked) props.onPick(picked); })}>
            Local folder…
          </Button>
        )}
      </Show>
    </div>
  );
}
