import { For, Show, createEffect, createMemo, createSignal } from "solid-js";
import type { JSX } from "@solidjs/web";
import { createApi, isFailure, type FunctionReference, type Id } from "@tokamaq/sdk";
import { useClient } from "@tokamaq/sdk/client";
import { Button, Chip, Icon, ScrollArea, icons } from "@tokamaq/ui";
import {
  InlineCommentBox,
  announceSent,
  formatQuoteComment,
  resolveFolder,
  submitDraft,
  useHighlightToType,
} from "plugin:chat/client";
import { api } from "../../server/_generated/api";

const chatApi = createApi<{
  messages: { post: FunctionReference<"mutation", { threadId: Id<"threads">; text: string }, Id<"messages">> };
}>("chat");
import type { FileEntry, ReadFileResult, RepoTree } from "../../server/files";
import { review } from "../lib/changes";
import { openFileInPanel, rememberTrees, selectedFile } from "../lib/files-state";
import { branchIcon } from "../lib/icons";
import { ensureGrammar, highlightLine, languageBadge, tokenClass } from "../lib/syntax";

const CHEVRON_RIGHT =
  "M13.1717 12.0007L8.22192 7.05093L9.63614 5.63672L16.0001 12.0007L9.63614 18.3646L8.22192 16.9504L13.1717 12.0007Z";
const REFRESH_ICON =
  "M5.46257 4.43262C7.21556 2.91688 9.5007 2 12 2C17.5228 2 22 6.47715 22 12C22 14.1361 21.3302 16.1158 20.1892 17.7406L17 12H20C20 7.58172 16.4183 4 12 4C9.84982 4 7.89777 4.84827 6.46023 6.22842L5.46257 4.43262ZM18.5374 19.5674C16.7844 21.0831 14.4993 22 12 22C6.47715 22 2 17.5228 2 12C2 9.86386 2.66979 7.88416 3.8108 6.25944L7 12H4C4 16.4183 7.58172 20 12 20C14.1502 20 16.1022 19.1517 17.5398 17.7716L18.5374 19.5674Z";

type TreeNode =
  | { kind: "dir"; name: string; path: string; modified: boolean; children: TreeNode[] }
  | { kind: "file"; name: string; path: string; modified: boolean };

function buildTree(files: readonly FileEntry[]): TreeNode[] {
  type MutableDir = { kind: "dir"; name: string; path: string; modified: boolean; map: Map<string, MutableDir | TreeNode> };
  const root: MutableDir = { kind: "dir", name: "", path: "", modified: false, map: new Map() };

  for (const file of files) {
    const parts = file.path.split("/");
    let dir = root;
    let prefix = "";
    for (let i = 0; i < parts.length - 1; i++) {
      const part = parts[i]!;
      prefix = prefix ? `${prefix}/${part}` : part;
      let next = dir.map.get(part) as MutableDir | undefined;
      if (!next || next.kind !== "dir") {
        next = { kind: "dir", name: part, path: prefix, modified: false, map: new Map() };
        dir.map.set(part, next);
      }
      if (file.modified) next.modified = true;
      dir = next;
    }
    const name = parts[parts.length - 1]!;
    dir.map.set(name, { kind: "file", name, path: file.path, modified: file.modified });
  }

  function finalize(dir: MutableDir): TreeNode[] {
    const list: TreeNode[] = [];
    for (const child of dir.map.values()) {
      if (child.kind === "dir" && "map" in child) {
        list.push({
          kind: "dir",
          name: child.name,
          path: child.path,
          modified: child.modified,
          children: finalize(child),
        });
      } else {
        list.push(child as TreeNode);
      }
    }
    return list.sort((a, b) => {
      if (a.kind !== b.kind) return a.kind === "dir" ? -1 : 1;
      return a.name.localeCompare(b.name);
    });
  }

  return finalize(root);
}

/**
 * Multi-repo Files panel: collapsible multi-repo file tree on the left
 * ("Go to file" filter + amber modified dots) and a clean read-only file
 * viewer on the right with syntax highlighting, amber changed-line gutters,
 * and highlight-and-type inline commenting.
 */
export function FilesPanel(props: { readonly threadId: Id<"threads"> }): JSX.Element {
  const client = useClient();
  const [repos, setRepos] = createSignal<RepoTree[]>([]);
  const [loadingTree, setLoadingTree] = createSignal(true);
  const [query, setQuery] = createSignal("");
  const [collapsedRepos, setCollapsedRepos] = createSignal<ReadonlySet<string>>(new Set());
  const [expandedDirs, setExpandedDirs] = createSignal<ReadonlySet<string>>(new Set());
  const [fileData, setFileData] = createSignal<ReadFileResult | null>(null);
  const [loadingFile, setLoadingFile] = createSignal(false);
  const [fileError, setFileError] = createSignal<string>();
  const [commentDraft, setCommentDraft] = createSignal<{ quote: string; initialText: string }>();
  const [submittingComment, setSubmittingComment] = createSignal(false);
  let codeEl: HTMLDivElement | undefined;

  useHighlightToType(
    () => (fileData() && !fileData()!.binary ? codeEl : undefined),
    (draft) => setCommentDraft(draft),
  );

  async function loadTree() {
    setLoadingTree(true);
    try {
      const result = await client.action(api.files.tree, { threadId: props.threadId });
      if (isFailure(result)) return;
      setRepos(result.repos);
      rememberTrees(props.threadId, result.repos);

      const current = selectedFile();
      if (!current || current.threadId !== props.threadId) {
        const firstRepo = result.repos.find((r) => r.files.length > 0);
        const firstFile = firstRepo?.files.find((f) => f.modified) ?? firstRepo?.files[0];
        if (firstRepo && firstFile) {
          openFileInPanel({ threadId: props.threadId, repoPath: firstRepo.path, filePath: firstFile.path });
        }
      }
    } finally {
      setLoadingTree(false);
    }
  }

  createEffect(
    () => props.threadId,
    () => {
      void loadTree();
    },
  );

  const activeTarget = () => {
    const target = selectedFile();
    return target && target.threadId === props.threadId ? target : undefined;
  };

  createEffect(
    () => {
      const target = activeTarget();
      return target ? `${target.repoPath}\n${target.filePath}` : undefined;
    },
    (key) => {
      setCommentDraft(undefined);
      setFileError(undefined);
      if (!key) {
        setFileData(null);
        return;
      }
      const [repoPath, filePath] = key.split("\n") as [string, string];
      let live = true;
      setLoadingFile(true);
      void client
        .action(api.files.read, { threadId: props.threadId, repoPath, filePath })
        .then((res) => {
          if (!live) return;
          if (isFailure(res)) {
            setFileError("Could not read this file.");
            setFileData(null);
            return;
          }
          setFileData(res);
          void ensureGrammar(client, res.language);
        })
        .catch((err) => {
          if (!live) return;
          setFileError(err instanceof Error ? err.message : "Could not read this file.");
          setFileData(null);
        })
        .finally(() => {
          if (live) setLoadingFile(false);
        });
      return () => {
        live = false;
      };
    },
  );

  const filteredRepos = createMemo(() => {
    const q = query().trim().toLowerCase();
    return repos().map((repo) => {
      const files = q ? repo.files.filter((f) => f.path.toLowerCase().includes(q)) : repo.files;
      return { ...repo, files, tree: q ? null : buildTree(files) };
    });
  });

  const changedLineSet = createMemo(() => new Set(fileData()?.changedLines ?? []));
  const lines = createMemo(() => (fileData()?.content ? fileData()!.content.split("\n") : []));

  function toggleRepo(repoPath: string) {
    setCollapsedRepos((prev) => {
      const next = new Set(prev);
      if (next.has(repoPath)) next.delete(repoPath);
      else next.add(repoPath);
      return next;
    });
  }

  function toggleDir(key: string) {
    setExpandedDirs((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  async function submitCodeComment(comment: string) {
    const draft = commentDraft();
    const file = fileData();
    if (!draft || !file || submittingComment()) return;
    setSubmittingComment(true);
    try {
      const source = `${file.repoName}/${file.filePath}`;
      const text = formatQuoteComment({ source, quote: draft.quote, comment });
      if (!(await submitDraft({ threadId: props.threadId, text, intent: "steer" }))) {
        const messageId = await client.mutation(chatApi.messages.post, { threadId: props.threadId, text });
        const folder = await resolveFolder(client, props.threadId);
        announceSent({ threadId: props.threadId, messageId, text, folder, first: false });
      }
      setCommentDraft(undefined);
    } finally {
      setSubmittingComment(false);
    }
  }

  function renderNodes(repoPath: string, nodes: readonly TreeNode[], depth: number): JSX.Element {
    return (
      <For each={nodes}>
        {(item) => {
          if (item.kind === "dir") {
            const dirKey = `${repoPath}:${item.path}`;
            const isOpen = () => expandedDirs().has(dirKey) || item.modified;
            return (
              <div class="flex flex-col">
                <button
                  type="button"
                  style={{ "padding-left": `${depth * 12 + 8}px` }}
                  onClick={() => toggleDir(dirKey)}
                  class="flex h-7 items-center gap-1 rounded-sm pe-2 text-left text-row text-ink-2 hover:bg-lifted/40 hover:text-ink"
                >
                  <Icon
                    path={isOpen() ? icons.chevronDown : CHEVRON_RIGHT}
                    size={14}
                    class="shrink-0 text-ink-3"
                  />
                  <span class="min-w-0 flex-1 truncate">{item.name}</span>
                  <Show when={item.modified}>
                    <span class="h-[6px] w-[6px] shrink-0 rounded-full bg-warn/50" />
                  </Show>
                </button>
                <Show when={isOpen()}>{renderNodes(repoPath, item.children, depth + 1)}</Show>
              </div>
            );
          }
          const isSelected = () =>
            activeTarget()?.repoPath === repoPath && activeTarget()?.filePath === item.path;
          return (
            <button
              type="button"
              style={{ "padding-left": `${depth * 12 + 24}px` }}
              onClick={() => openFileInPanel({ threadId: props.threadId, repoPath, filePath: item.path })}
              class={
                isSelected()
                  ? "flex h-7 items-center gap-2 rounded-sm bg-lifted pe-2 text-left text-row text-ink"
                  : "flex h-7 items-center gap-2 rounded-sm pe-2 text-left text-row text-ink-2 hover:bg-lifted/40 hover:text-ink"
              }
            >
              <span class="min-w-0 flex-1 truncate">{item.name}</span>
              <Show when={item.modified}>
                <span aria-label="Modified" class="h-[6px] w-[6px] shrink-0 rounded-full bg-warn" />
              </Show>
            </button>
          );
        }}
      </For>
    );
  }

  return (
    <section
      aria-label="Files"
      data-part="files-panel"
      class="flex h-full min-h-0 flex-1 flex-col border-l border-edge-soft surface-stage"
    >
      <header class="flex h-10 shrink-0 items-center justify-between gap-2 border-b border-edge-soft px-3">
        <div class="flex items-center gap-2">
          <span class="text-row font-medium text-ink">Files</span>
          <Show when={repos().length > 1}>
            <span class="text-data text-ink-3">{repos().length} repos</span>
          </Show>
        </div>
        <div class="flex items-center gap-1">
          <Button variant="ghost" size="sm" icon={REFRESH_ICON} label="Refresh files" onClick={() => void loadTree()} />
          <Button variant="ghost" size="sm" icon={icons.close} label="Close panel" onClick={() => review.set(undefined)} />
        </div>
      </header>

      <div class="flex min-h-0 flex-1">
        <aside class="flex w-[228px] shrink-0 flex-col border-r border-edge-soft surface-tray">
          <div class="border-b border-edge-soft p-2">
            <input
              type="text"
              aria-label="Go to file"
              placeholder="Go to file..."
              value={query()}
              onInput={(event) => setQuery(event.currentTarget.value)}
              class="h-8 w-full rounded-sm border border-edge-soft surface-card px-2 text-row text-ink outline-none placeholder:text-ink-3 focus:border-edge-strong"
            />
          </div>
          <ScrollArea class="min-h-0 flex-1">
            <div class="flex flex-col gap-2 p-2">
              <Show when={!loadingTree()} fallback={<p class="px-2 py-2 text-label text-ink-3">Loading files...</p>}>
                <For each={filteredRepos()} keyed={(repo) => repo.path}>
                  {(repo) => {
                    const collapsed = () => collapsedRepos().has(repo().path);
                    return (
                      <div class="flex flex-col gap-1">
                        <button
                          type="button"
                          onClick={() => toggleRepo(repo().path)}
                          class="flex h-7 items-center gap-1 rounded-sm px-1 text-left text-label font-medium text-ink hover:bg-lifted/40"
                        >
                          <Icon
                            path={collapsed() ? CHEVRON_RIGHT : icons.chevronDown}
                            size={14}
                            class="shrink-0 text-ink-3"
                          />
                          <span class="min-w-0 flex-1 truncate">{repo().name}</span>
                          <Show when={repo().modifiedCount > 0}>
                            <span class="shrink-0 font-mono text-data text-warn">{repo().modifiedCount}</span>
                          </Show>
                        </button>
                        <Show when={!collapsed()}>
                          <Show
                            when={repo().tree}
                            fallback={
                              <For each={repo().files}>
                                {(file) => {
                                  const isSelected = () =>
                                    activeTarget()?.repoPath === repo().path && activeTarget()?.filePath === file.path;
                                  return (
                                    <button
                                      type="button"
                                      onClick={() =>
                                        openFileInPanel({
                                          threadId: props.threadId,
                                          repoPath: repo().path,
                                          filePath: file.path,
                                        })
                                      }
                                      class={
                                        isSelected()
                                          ? "flex h-7 items-center gap-2 rounded-sm bg-lifted px-2 text-left text-data text-ink"
                                          : "flex h-7 items-center gap-2 rounded-sm px-2 text-left text-data text-ink-2 hover:bg-lifted/40 hover:text-ink"
                                      }
                                    >
                                      <span class="min-w-0 flex-1 truncate">{file.path}</span>
                                      <Show when={file.modified}>
                                        <span class="h-[6px] w-[6px] shrink-0 rounded-full bg-warn" />
                                      </Show>
                                    </button>
                                  );
                                }}
                              </For>
                            }
                          >
                            {(tree) => renderNodes(repo().path, tree(), 0)}
                          </Show>
                        </Show>
                      </div>
                    );
                  }}
                </For>
              </Show>
            </div>
          </ScrollArea>
        </aside>

        <div class="flex min-w-0 flex-1 flex-col">
          <Show
            when={fileData()}
            fallback={
              <div class="flex flex-1 items-center justify-center p-6 text-row text-ink-3">
                {loadingFile() ? "Opening file..." : fileError() ?? "Select a file from the tree."}
              </div>
            }
          >
            {(file) => (
              <>
                <div class="flex h-9 shrink-0 items-center justify-between gap-2 border-b border-edge-soft px-3">
                  <div class="flex min-w-0 items-center gap-2">
                    <Chip mono icon={branchIcon} label={file().repoName} class="shrink-0">
                      {file().repoName}
                    </Chip>
                    <span class="truncate font-mono text-data text-ink-2">{file().filePath}</span>
                  </div>
                  <span class="shrink-0 rounded-sm border border-edge-soft surface-chip px-2 py-[2px] font-mono text-data text-ink-3">
                    {languageBadge(file().language)}
                  </span>
                </div>

                <Show when={commentDraft()}>
                  {(draft) => (
                    <div class="border-b border-edge-soft px-3 pb-3">
                      <InlineCommentBox
                        quote={draft().quote}
                        source={`${file().repoName}/${file().filePath}`}
                        initialText={draft().initialText}
                        submitting={submittingComment()}
                        onCancel={() => setCommentDraft(undefined)}
                        onSubmit={(comment) => void submitCodeComment(comment)}
                      />
                    </div>
                  )}
                </Show>

                <ScrollArea class="min-h-0 flex-1">
                  <Show
                    when={!file().binary}
                    fallback={<p class="p-4 text-row text-ink-3">Binary file cannot be displayed as text.</p>}
                  >
                    <div
                      ref={(el) => (codeEl = el)}
                      data-part="file-viewer-code"
                      class="py-2 font-mono text-data leading-5"
                    >
                      <For each={lines()}>
                        {(line, index) => {
                          const lineNumber = () => index() + 1;
                          const changed = () => changedLineSet().has(lineNumber());
                          const tokens = () => highlightLine(line, file().language);
                          return (
                            <div
                              class={
                                changed()
                                  ? "flex border-l-2 border-warn bg-warn/10 px-3"
                                  : "flex border-l-2 border-transparent px-3"
                              }
                            >
                              <span class="w-10 shrink-0 select-none pe-3 text-right text-ink-3">
                                {lineNumber()}
                              </span>
                              <span class="min-w-0 flex-1 whitespace-pre">
                                <For each={tokens()}>
                                  {(tok) => <span class={tokenClass(tok.kind)}>{tok.text}</span>}
                                </For>
                              </span>
                            </div>
                          );
                        }}
                      </For>
                      <Show when={file().truncated}>
                        <p class="px-4 py-2 text-label text-ink-3">File truncated at 512 KB.</p>
                      </Show>
                    </div>
                  </Show>
                </ScrollArea>
              </>
            )}
          </Show>
        </div>
      </div>
    </section>
  );
}
