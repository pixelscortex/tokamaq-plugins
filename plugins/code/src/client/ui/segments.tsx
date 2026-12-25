import { For } from "solid-js";
import type { JSX } from "@solidjs/web";
import { Button } from "@tokamaq/ui";

/** A choice between a few words on one tray; the chosen one is lifted. */
export function Segments<T extends string>(props: {
  readonly label: string;
  readonly value: T;
  readonly options: readonly (readonly [T, string])[];
  readonly disabled?: boolean;
  readonly onChange: (value: T) => void;
}): JSX.Element {
  return (
    <div role="group" aria-label={props.label} class="flex shrink-0 rounded-sm surface-tray *:aria-pressed:bg-lifted *:aria-pressed:text-ink">
      <For each={props.options}>
        {([value, label]) => (
          <Button variant="ghost" type="button" disabled={props.disabled} aria-pressed={props.value === value ? "true" : "false"}
            onClick={() => props.onChange(value)}>
            {label}
          </Button>
        )}
      </For>
    </div>
  );
}

export const workspaceOptions = [["worktrees", "Own worktrees"], ["original", "Original folders"]] as const;
