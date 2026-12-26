import { For, createMemo, createSignal } from "solid-js";
import type { JSX } from "@solidjs/web";
import { isFailure } from "@tokamaq/sdk";
import { useClient } from "@tokamaq/sdk/client";
import { Icon, Menu, icons } from "@tokamaq/ui";
import { api } from "../../server/_generated/api";
import { onRunner } from "../lib/runner";

/** The branch new worktrees start from. Its list is read when it opens, so it is never stale. */
export function BranchSelect(props: {
  readonly repo: string;
  readonly path: string;
  readonly value: string;
  readonly onChange: (branch: string) => void;
}): JSX.Element {
  const client = useClient();
  const [branches, setBranches] = createSignal<readonly string[]>([]);
  const [problem, setProblem] = createSignal<string>();
  const listed = createMemo(() => [...new Set([props.value, ...branches()].filter(Boolean))]);

  async function load() {
    try {
      const found = await onRunner(client, () => client.action(api.worktrees.branches, { folder: props.path }));
      if (isFailure(found)) throw new Error();
      setBranches(found);
      setProblem(undefined);
    } catch {
      setProblem("Couldn’t read this repository’s branches.");
    }
  }

  return (
    <Menu.Root onOpenChange={(open: boolean) => open && void load()} onAction={(value: string) => props.onChange(value)}>
      <Menu.Trigger variant="ghost">
        <span class="flex items-center gap-2">
          <span class="sr-only">{props.repo} starts from </span>
          <span class="max-w-branch truncate font-mono text-data font-normal">{props.value || "main"}</span>
          <Icon path={icons.chevronDown} size={12} class="shrink-0 text-ink-3" />
        </span>
      </Menu.Trigger>
      <Menu.Content align="end">
        <For each={listed()}>
          {(branch) => <Menu.Item value={branch}><span class="truncate font-mono text-data">{branch}</span></Menu.Item>}
        </For>
        {problem() && <p class="px-2 py-1 text-label text-ink-3">{problem()}</p>}
      </Menu.Content>
    </Menu.Root>
  );
}
