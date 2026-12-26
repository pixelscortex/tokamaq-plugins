import { For, Show, createEffect, createMemo, createSignal } from "solid-js";
import type { JSX } from "@solidjs/web";
import { Button, Icon, ScrollArea, icons } from "@tokamaq/ui";
import type { RepoTree } from "../../../server/files";
import { fileIcon, folderIcon } from "../../lib/file-icon";
import { ChangeMark } from "./change-mark";
import { buildTree, isUnder, type TreeNode } from "./tree-model";

export type TreeSelection = { readonly repoPath: string; readonly filePath: string };

/** One row of the tree: 28 tall, mono, the surface's hover and selected tones. */
const row =
  "flex h-tree-row w-full min-w-0 shrink-0 cursor-pointer items-center gap-1 rounded-sm px-2 text-start text-data text-ink-2 hover:bg-hover hover:text-ink focus-ring";

function changedLabel(count: number): string {
  return count ? `${count.toLocaleString("en")} changed` : "No changes";
}

/** 12 px per level, so a file's name starts under its folder's name. */
function Indent(props: { depth: number }): JSX.Element {
  return (
    <For each={Array.from({ length: props.depth })}>
      {() => <span aria-hidden="true" class="w-2 shrink-0" />}
    </For>
  );
}

type Dir = Extract<TreeNode, { kind: "dir" }>;

/** What a row needs from the tree it sits in. */
type TreeControl = {
  readonly isOpen: (repoPath: string, dir: Dir) => boolean;
  readonly setOpen: (repoPath: string, dir: Dir, open: boolean) => void;
  readonly isSelected: (repoPath: string, filePath: string) => boolean;
  readonly open: (target: TreeSelection) => void;
};

/** One level of a repository: its folders, then its files. */
function Nodes(props: {
  readonly repoPath: string;
  readonly items: readonly TreeNode[];
  readonly depth: number;
  readonly tree: TreeControl;
}): JSX.Element {
  return (
    <For each={props.items} keyed={(item) => item.path}>
      {(item) => (
        <Show
          when={item().kind === "dir" ? (item() as Dir) : undefined}
          fallback={
            <button
              type="button"
              data-tree-row
              data-part="file-row"
              title={item().path}
              aria-current={props.tree.isSelected(props.repoPath, item().path) ? "true" : undefined}
              onClick={() => props.tree.open({ repoPath: props.repoPath, filePath: item().path })}
              class={[row, "aria-[current=true]:bg-selected aria-[current=true]:font-medium aria-[current=true]:text-ink"]}
            >
              <Indent depth={props.depth} />
              <Icon path={fileIcon(item().name)} size={16} />
              <span class="min-w-0 flex-1 truncate">{item().name}</span>
              <ChangeMark change={item().modified ? "modified" : undefined} />
            </button>
          }
        >
          {(dir) => (
            <>
              <button
                type="button"
                data-tree-row
                data-part="folder-row"
                title={dir().path}
                aria-expanded={props.tree.isOpen(props.repoPath, dir()) ? "true" : "false"}
                onClick={() => props.tree.setOpen(props.repoPath, dir(), !props.tree.isOpen(props.repoPath, dir()))}
                class={row}
              >
                <Indent depth={props.depth} />
                <Icon path={folderIcon(props.tree.isOpen(props.repoPath, dir()))} size={16} />
                <span class="min-w-0 flex-1 truncate">{dir().name}</span>
              </button>
              <Show when={props.tree.isOpen(props.repoPath, dir())}>
                <Nodes repoPath={props.repoPath} items={dir().children} depth={props.depth + 1} tree={props.tree} />
              </Show>
            </>
          )}
        </Show>
      )}
    </For>
  );
}

/**
 * The tree beside the code (Paper "Flow · Files & Code viewer", "Tree pane ·
 * right"): every repository attached to the thread, each with its branch and
 * its files. A folder holding a change, or the open file, starts open. Up and
 * Down move between rows; Left and Right close and open a folder.
 */
export function FileTree(props: {
  readonly repos: readonly RepoTree[];
  readonly loading: boolean;
  readonly selected: TreeSelection | undefined;
  readonly onOpen: (target: TreeSelection) => void;
  readonly onClose: () => void;
}): JSX.Element {
  const [closedRepos, setClosedRepos] = createSignal<ReadonlySet<string>>(new Set(), { ownedWrite: true });
  // Only what a person toggled: everything else follows the changes and the open file.
  const [toggled, setToggled] = createSignal<ReadonlyMap<string, boolean>>(new Map(), { ownedWrite: true });
  let list: HTMLDivElement | undefined;

  const trees = createMemo(() => props.repos.map((repo) => ({ repo, nodes: buildTree(repo.files) })));
  const changed = () => props.repos.reduce((sum, repo) => sum + repo.modifiedCount, 0);

  const dirKey = (repoPath: string, dirPath: string) => `${repoPath}\n${dirPath}`;
  const holdsSelected = (repoPath: string, dirPath: string) =>
    props.selected?.repoPath === repoPath && isUnder(props.selected.filePath, dirPath);
  const control: TreeControl = {
    isOpen: (repoPath, dir) =>
      toggled().get(dirKey(repoPath, dir.path)) ?? (dir.modified || holdsSelected(repoPath, dir.path)),
    setOpen: (repoPath, dir, open) => setToggled((current) => new Map(current).set(dirKey(repoPath, dir.path), open)),
    isSelected: (repoPath, filePath) =>
      props.selected?.repoPath === repoPath && props.selected.filePath === filePath,
    open: (target) => props.onOpen(target),
  };

  // A file opened from chat or from "Go to file" is shown in the tree, even in a folder closed by hand.
  createEffect(
    () => props.selected,
    (selected) => {
      if (!selected) return;
      setClosedRepos((closed) => {
        if (!closed.has(selected.repoPath)) return closed;
        const next = new Set(closed);
        next.delete(selected.repoPath);
        return next;
      });
      setToggled((current) => {
        const next = new Map(current);
        for (const [key, open] of current) {
          const [repoPath, dirPath] = key.split("\n") as [string, string];
          if (!open && repoPath === selected.repoPath && isUnder(selected.filePath, dirPath)) next.delete(key);
        }
        return next.size === current.size ? current : next;
      });
      // After the row is drawn: a folder may have just opened around it.
      requestAnimationFrame(() => list?.querySelector('[aria-current="true"]')?.scrollIntoView?.({ block: "nearest" }));
    },
  );

  function toggleRepo(repoPath: string) {
    setClosedRepos((closed) => {
      const next = new Set(closed);
      if (!next.delete(repoPath)) next.add(repoPath);
      return next;
    });
  }

  function onKeyDown(event: KeyboardEvent) {
    const from = event.target;
    if (!(from instanceof HTMLElement) || !list?.contains(from) || !from.hasAttribute("data-tree-row")) return;
    const step = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
    if (step) {
      const rows = [...list.querySelectorAll<HTMLElement>("[data-tree-row]")];
      const next = rows[rows.indexOf(from) + step];
      if (next) {
        event.preventDefault();
        next.focus();
      }
      return;
    }
    const expanded = from.getAttribute("aria-expanded");
    if ((event.key === "ArrowRight" && expanded === "false") || (event.key === "ArrowLeft" && expanded === "true")) {
      event.preventDefault();
      from.click();
    }
  }

  return (
    <aside
      aria-label="File tree"
      data-part="file-tree"
      class="flex min-w-0 flex-1 flex-col border-s border-edge-soft"
    >
      <header class="flex h-12 shrink-0 items-center justify-between ps-4 pe-2">
        <h2 class="text-row font-medium text-ink">Files</h2>
        <Button variant="ghost" icon={icons.close} label="Close panel" onClick={() => props.onClose()} />
      </header>

      <ScrollArea class="min-h-0 flex-1" label="Repository entries">
        <div ref={(element) => (list = element)} onKeyDown={onKeyDown} class="flex flex-col px-2 pb-2">
          <Show
            when={props.repos.length > 0}
            fallback={
              <p role="status" class="px-2 py-1 text-label font-normal text-ink-3">
                {props.loading ? "Reading files…" : "No repository is attached to this thread."}
              </p>
            }
          >
            <For each={trees()} keyed={(tree) => tree.repo.path}>
              {(tree) => (
                <section aria-label={tree().repo.name} data-part="repo" class="flex flex-col not-first:pt-2">
                  <button
                    type="button"
                    data-tree-row
                    data-part="repo-row"
                    title={tree().repo.path}
                    aria-expanded={closedRepos().has(tree().repo.path) ? "false" : "true"}
                    onClick={() => toggleRepo(tree().repo.path)}
                    class={row}
                  >
                    <Icon path={folderIcon(!closedRepos().has(tree().repo.path))} size={16} />
                    <span class="min-w-0 truncate font-medium text-ink">{tree().repo.name}</span>
                    <span class="min-w-0 flex-1 truncate text-ink-3">{tree().repo.branch ?? ""}</span>
                    <Show when={tree().repo.modifiedCount > 0}>
                      <span aria-label={changedLabel(tree().repo.modifiedCount)} class="shrink-0 text-info">
                        {tree().repo.modifiedCount.toLocaleString("en")}
                      </span>
                    </Show>
                  </button>
                  <Show when={!closedRepos().has(tree().repo.path)}>
                    <Show
                      when={tree().nodes.length > 0}
                      fallback={<p class="px-2 py-1 text-label font-normal text-ink-3">No files here.</p>}
                    >
                      <Nodes repoPath={tree().repo.path} items={tree().nodes} depth={1} tree={control} />
                    </Show>
                  </Show>
                </section>
              )}
            </For>
          </Show>
        </div>
      </ScrollArea>

      <footer class="flex h-8 shrink-0 items-center justify-between gap-2 px-4 text-data text-ink-3">
        <span>{props.loading && !props.repos.length ? "" : changedLabel(changed())}</span>
        <Show when={props.repos.length > 1}>
          <span>{props.repos.length} repos</span>
        </Show>
      </footer>
    </aside>
  );
}
