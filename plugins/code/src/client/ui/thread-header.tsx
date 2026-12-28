import { For, Show, createEffect, createSignal } from "solid-js";
import type { JSX } from "@solidjs/web";
import { isFailure } from "@tokamaq/sdk";
import { Region, useAction, useClient, useMutation, useQuery } from "@tokamaq/sdk/client";
import { Button, Chip, icons } from "@tokamaq/ui";
import { attachThreadFolder, projectFolderPicker, runnerFailureMessage, showNotice, type HeaderProps } from "plugin:chat/client";
import { api } from "../../server/_generated/api";
import type { AttachedRepo } from "../../server/repos";
import { branchOf, followBranch, openReview, review } from "../lib/changes";
import { onRunner, rememberClient, useRunnerEpoch } from "../lib/runner";
import { branchIcon, singleLayoutIcon, splitLayoutIcon } from "../lib/icons";
import { FilesPanel } from "./files-panel";
import { ReviewPanel } from "./review-panel";
import { WorktreeRecovery } from "./worktree-recovery";

/**
 * Multi-repo chips after the thread's title: primary repo + branch, any extra
 * attached repos (with quick detach), and a compact `+` button to attach another repo.
 */
export function BranchChip(props: HeaderProps): JSX.Element {
  const client = useClient();
  rememberClient(client);
  const epoch = useRunnerEpoch(client);
  const bind = useAction(attachThreadFolder);
  const attach = useMutation(api["repo-data"].attach);
  const detach = useMutation(api["repo-data"].detach);
  const extraRepos = useQuery(api["repo-data"].list, () => ({ threadId: props.thread._id }));
  const [resolved, setResolved] = createSignal<AttachedRepo[]>([]);

  createEffect(
    () => [props.thread._id, epoch(), props.thread.folder?.path] as const,
    ([threadId]) => followBranch(client, threadId),
  );

  createEffect(
    () => {
      const list = extraRepos() ?? [];
      // An agent renames the branch of every worktree at once, so the first one's name covers them all.
      return list.length ? `${props.thread._id}:${branchOf(props.thread._id)}:${list.map((r) => r.path).join("|")}` : undefined;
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

  const canBind = () => props.thread.canAttachLocal === true && !props.thread.folder?.path &&
    !!projectFolderPicker();

  async function addRepo() {
    const threadId = props.thread._id;
    const generation = epoch();
    const first = canBind();
    try {
      const picked = await projectFolderPicker()?.();
      if (!picked || threadId !== props.thread._id || generation !== epoch() || first !== canBind()) return;
      if (first) {
        const result = await bind({ threadId, path: picked });
        if (isFailure(result))
          throw new Error(runnerFailureMessage(result.kind, "Code", "The Runner couldn’t attach this folder."));
      } else {
        await attach({ threadId, path: picked });
      }
    } catch (reason) {
      showNotice(reason instanceof Error ? reason.message : "Could not attach the repository.");
    }
  }

  async function detachRepo(repoPath: string) {
    await detach({ threadId: props.thread._id, path: repoPath });
  }

  const primaryBranch = () => branchOf(props.thread._id);
  const extras = () => resolved().filter((r) => !r.primary);
  const primaryRepo = () => resolved().find((r) => r.primary);

  return (
    <div class="flex min-w-0 max-w-[48%] items-center gap-1">
      <div class="flex min-w-0 items-center gap-1 overflow-x-auto [scrollbar-width:none]">
        <Show when={primaryBranch() || primaryRepo()}>
          <RepositoryChip name={primaryRepo()?.name} branch={primaryBranch()} />
        </Show>
        <For each={extras()} keyed={(repo) => repo.path}>
          {(repo) => (
            <RepositoryChip name={repo().name} branch={repo().branch}
              onDetach={extraRepos()?.some((item) => item.worktree && item.path === repo().path) ? undefined : () => void detachRepo(repo().path)} />
          )}
        </For>
      </div>
      <Show when={canBind() || props.thread.folder?.kind === "chosen" || primaryBranch()}>
        <Button
          variant="ghost"
          size="sm"
          icon={icons.add}
          label="Attach repository"
          onClick={() => void addRepo()}
        />
      </Show>

      <Show keyed when={props.thread.folderOrigin ? props.thread._id : undefined}>
        {(threadId) => <WorktreeRecovery threadId={threadId} settled={props.surface === "code" && props.thread.archived} />}
      </Show>
    </div>
  );
}

/** One repository in the header. Only secondary checkouts can be detached. */
export function RepositoryChip(props: { name?: string; branch?: string | null; onDetach?: () => void }): JSX.Element {
  const title = () => [props.name, props.branch].filter(Boolean).join(" · ");
  return (
    <Show when={props.onDetach} fallback={
      <Chip mono icon={branchIcon} label={props.name ? title() : `Branch ${props.branch}`} class="shrink-0">
        {title()}
      </Chip>
    }>
      <span class="inline-flex h-8 shrink-0 items-center gap-1 rounded-sm bg-chip px-2 font-mono text-data whitespace-nowrap text-ink-2">
        <span>{title()}</span>
        <button type="button" aria-label={`Detach ${props.name}`} onClick={props.onDetach}
          class="text-ink-3 transition-colors hover:text-ink">×</button>
      </span>
    </Show>
  );
}

/**
 * The layout control before the thread menu: thread alone, or beside the Files panel.
 */
export function ReviewToggle(props: HeaderProps): JSX.Element {
  const extraRepos = useQuery(api["repo-data"].list, () => ({ threadId: props.thread._id }));
  const open = () => review()?.threadId === props.thread._id;
  /** A turn's review is open instead: "Files panel" goes to the files. */
  const files = () => open() && !review()?.turnId;
  const available = () =>
    Boolean(branchOf(props.thread._id)) ||
    props.thread.folder?.kind === "chosen" ||
    (extraRepos()?.length ?? 0) > 0;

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
          aria-pressed={files() ? "true" : "false"}
          onClick={() => openReview(props.thread._id)}
        />
      </div>
    </Show>
  );
}

/**
 * What is open on this header's thread, in the shell's panel region: one turn's
 * changes from its change card, otherwise the Files panel.
 */
export function ReviewPanelMount(props: HeaderProps): JSX.Element {
  const extraRepos = useQuery(api["repo-data"].list, () => ({ threadId: props.thread._id }));
  const available = () =>
    Boolean(branchOf(props.thread._id)) ||
    props.thread.folder?.kind === "chosen" ||
    (extraRepos()?.length ?? 0) > 0;

  return (
    <Show when={available() && review()?.threadId === props.thread._id}>
      <Region.Panel>
        <Show
          when={review()?.turnId}
          fallback={
            <FilesPanel threadId={props.thread._id} repositories={JSON.stringify(extraRepos()?.map((repo) => repo.path) ?? [])} />
          }
        >
          {(turnId) => <ReviewPanel threadId={props.thread._id} turnId={turnId()} />}
        </Show>
      </Region.Panel>
    </Show>
  );
}
