import { For, Show, createEffect, createSignal } from "solid-js";
import type { JSX } from "@solidjs/web";
import { isFailure } from "@tokamaq/sdk";
import { Region, useClient, useQuery } from "@tokamaq/sdk/client";
import { Button, Chip, icons } from "@tokamaq/ui";
import type { HeaderProps } from "plugin:chat/client";
import { api } from "../../server/_generated/api";
import type { AttachedRepo } from "../../server/repos";
import { branchOf, followBranch, openReview, review } from "../lib/changes";
import { onRunner, rememberClient } from "../lib/runner";
import { branchIcon, singleLayoutIcon, splitLayoutIcon } from "../lib/icons";
import { FilesPanel } from "./files-panel";
import { WorktreeRecovery } from "./worktree-recovery";

/**
 * Multi-repo chips after the thread's title: primary repo + branch, any extra
 * attached repos (with quick detach), and a compact `+` button to attach another repo.
 */
export function BranchChip(props: HeaderProps): JSX.Element {
  const client = useClient();
  rememberClient(client);
  const extraRepos = useQuery(client, api["repo-data"].list, () => ({ threadId: props.thread._id }));
  const [resolved, setResolved] = createSignal<AttachedRepo[]>([]);

  createEffect(
    () => props.thread._id,
    (threadId) => followBranch(client, threadId),
  );

  createEffect(
    () => {
      const list = extraRepos.data() ?? [];
      return list.length ? `${props.thread._id}:${list.map((r) => r.path).join("|")}` : undefined;
    },
    (key) => {
      if (!key) {
        setResolved([]);
        return;
      }
      let active = true;
      void onRunner(client, () => client.action(api.repos.allForThread, { threadId: props.thread._id }))
        .then((list) => {
          if (active && list && !isFailure(list)) setResolved(list);
        })
        .catch(() => {});
      return () => {
        active = false;
      };
    },
  );

  async function addRepo() {
    const picked = await window.tokamaqChooseProjectFolder?.();
    if (!picked) return;
    await client.mutation(api["repo-data"].attach, { threadId: props.thread._id, path: picked });
  }

  async function detachRepo(repoPath: string) {
    await client.mutation(api["repo-data"].detach, { threadId: props.thread._id, path: repoPath });
  }

  const primaryBranch = () => branchOf(props.thread._id);
  const extras = () => resolved().filter((r) => !r.primary);
  const primaryRepo = () => resolved().find((r) => r.primary);

  return (
    <div class="ms-2 flex shrink-0 items-center gap-1">
      <Show when={primaryBranch() || primaryRepo()}>
        <Chip
          mono
          icon={branchIcon}
          label={primaryRepo() ? `${primaryRepo()!.name}${primaryBranch() ? ` · ${primaryBranch()}` : ""}` : `Branch ${primaryBranch()}`}
          class="shrink-0"
        >
          {primaryRepo()
            ? `${primaryRepo()!.name}${primaryBranch() ? ` · ${primaryBranch()}` : ""}`
            : primaryBranch()}
        </Chip>
      </Show>

      <For each={extras()} keyed={(repo) => repo.path}>
        {(repo) => (
          <span class="group inline-flex items-center gap-1 rounded-sm border border-edge-soft surface-chip px-2 py-[2px] font-mono text-data text-ink-2">
            <span>{repo().name}{repo().branch ? ` · ${repo().branch}` : ""}</span>
            <button
              type="button"
              aria-label={`Detach ${repo().name}`}
              onClick={() => void detachRepo(repo().path)}
              class="text-ink-3 transition-colors hover:text-ink"
            >
              ×
            </button>
          </span>
        )}
      </For>

      <Show when={props.thread.folder?.kind === "chosen" || primaryBranch()}>
        <Button
          variant="ghost"
          size="sm"
          icon={icons.add}
          label="Attach repository"
          onClick={() => void addRepo()}
        />
      </Show>

      <Show keyed when={props.thread.folderOrigin ? props.thread._id : undefined}>
        {(threadId) => <WorktreeRecovery threadId={threadId} />}
      </Show>
    </div>
  );
}

/**
 * The layout control before the thread menu: thread alone, or beside the Files panel.
 */
export function ReviewToggle(props: HeaderProps): JSX.Element {
  const client = useClient();
  const extraRepos = useQuery(client, api["repo-data"].list, () => ({ threadId: props.thread._id }));
  const open = () => review()?.threadId === props.thread._id;
  const available = () =>
    Boolean(branchOf(props.thread._id)) ||
    props.thread.folder?.kind === "chosen" ||
    (extraRepos.data()?.length ?? 0) > 0;

  return (
    <Show when={available()}>
      <div
        role="group"
        aria-label="Layout"
        class="flex rounded-sm surface-tray *:aria-pressed:bg-lifted *:aria-pressed:text-ink"
      >
        <Button
          variant="ghost"
          icon={singleLayoutIcon}
          label="Thread only"
          aria-pressed={open() ? "false" : "true"}
          onClick={() => review.set(undefined)}
        />
        <Button
          variant="ghost"
          icon={splitLayoutIcon}
          label="Files panel"
          aria-pressed={open() ? "true" : "false"}
          onClick={() => openReview(props.thread._id)}
        />
      </div>
    </Show>
  );
}

/**
 * The Files panel in the shell's panel region while open on this header's thread.
 */
export function ReviewPanelMount(props: HeaderProps): JSX.Element {
  const client = useClient();
  const extraRepos = useQuery(client, api["repo-data"].list, () => ({ threadId: props.thread._id }));
  const available = () =>
    Boolean(branchOf(props.thread._id)) ||
    props.thread.folder?.kind === "chosen" ||
    (extraRepos.data()?.length ?? 0) > 0;

  return (
    <Show when={available() && review()?.threadId === props.thread._id}>
      <Region.Panel>
        <FilesPanel threadId={props.thread._id} />
      </Region.Panel>
    </Show>
  );
}
