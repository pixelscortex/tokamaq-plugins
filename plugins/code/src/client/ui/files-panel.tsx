import { Show, createEffect, createMemo, createSignal, onCleanup, useContext } from "solid-js";
import type { JSX } from "@solidjs/web";
import { isFailure, type Id } from "@tokamaq/sdk";
import { ShortcutContext, state, useAction, useClient, useMutation, type Shortcuts } from "@tokamaq/sdk/client";
import { Button, FileName, Resizable, ScrollArea, StatusIcon, icons } from "@tokamaq/ui";
import {
  InlineCommentBox,
  messageApi,
  announceSent,
  formatQuoteComment,
  resolveFolder,
  submitDraft,
  useHighlightToType,
} from "plugin:chat/client";
import { api } from "../../server/_generated/api";

import type { ReadFileResult, RepoTree } from "../../server/files";
import { review } from "../lib/changes";
import { openFileInPanel, rememberTrees, selectedFile } from "../lib/files-state";
import { languageBadge } from "../lib/syntax";
import { CodeView, type CodeSelection } from "./files/code-view";
import { FileTree } from "./files/file-tree";
import { GoToFile } from "./files/go-to-file";

// Remix Icon 4.9.1 (Apache-2.0): refresh, text-wrap and file-copy.
const REFRESH_ICON =
  "M5.46257 4.43262C7.21556 2.91688 9.5007 2 12 2C17.5228 2 22 6.47715 22 12C22 14.1361 21.3302 16.1158 20.1892 17.7406L17 12H20C20 7.58172 16.4183 4 12 4C9.84982 4 7.89777 4.84827 6.46023 6.22842L5.46257 4.43262ZM18.5374 19.5674C16.7844 21.0831 14.4993 22 12 22C6.47715 22 2 17.5228 2 12C2 9.86386 2.66979 7.88416 3.8108 6.25944L7 12H4C4 16.4183 7.58172 20 12 20C14.1502 20 16.1022 19.1517 17.5398 17.7716L18.5374 19.5674Z";
const WRAP_ICON =
  "M15 18H16.5C17.8807 18 19 16.8807 19 15.5C19 14.1193 17.8807 13 16.5 13H3V11H16.5C18.9853 11 21 13.0147 21 15.5C21 17.9853 18.9853 20 16.5 20H15V22L11 19L15 16V18ZM3 4H21V6H3V4ZM9 18V20H3V18H9Z";
const COPY_ICON =
  "M6.9998 6V3C6.9998 2.44772 7.44752 2 7.9998 2H19.9998C20.5521 2 20.9998 2.44772 20.9998 3V17C20.9998 17.5523 20.5521 18 19.9998 18H16.9998V20.9991C16.9998 21.5519 16.5499 22 15.993 22H4.00666C3.45059 22 3 21.5554 3 20.9991L3.0026 7.00087C3.0027 6.44811 3.45264 6 4.00942 6H6.9998ZM5.00242 8L5.00019 20H14.9998V8H5.00242ZM8.9998 6H16.9998V16H18.9998V4H8.9998V6Z";

const apple = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);

/** Long lines wrap or scroll sideways; the choice follows the person from file to file. */
const wrapLines = state(false);

function isEditable(target: Element | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName);
}

/** The shell's shortcuts, or nothing where the panel is drawn without a shell around it. */
function shellShortcuts(): Shortcuts | undefined {
  try {
    return useContext(ShortcutContext);
  } catch {
    return undefined;
  }
}

function baseName(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1);
}

function count(n: number, noun: string): string {
  return `${n.toLocaleString("en")} ${n === 1 ? noun : `${noun}s`}`;
}

/**
 * The Files panel (Paper "Flow · Files & Code viewer", "1 · Side Files Panel
 * beside Chat"): the code on the left under an inset "Go to file…" field, the
 * tree of every attached repository on the right. The viewer is read-only:
 * syntax colour, a bar beside each changed line, wrap, copy and refresh, and
 * quoting a selection into the thread (select and type, or "Quote in chat").
 * Below 440 px the tree gives its room to the code.
 */
export function FilesPanel(props: { readonly threadId: Id<"threads">; readonly repositories?: string }): JSX.Element {
  const client = useClient();
  const readTree = useAction(api.files.tree);
  const readFile = useAction(api.files.read);
  const changedLines = useAction(api.files.changedLines);
  const postMessage = useMutation(messageApi.post);
  const [epoch, setEpoch] = createSignal(client.cacheEpoch, { ownedWrite: true });
  onCleanup(client.onCacheReset(() => {
    selectedFile.set(undefined);
    setEpoch(client.cacheEpoch);
  }));
  const [repos, setRepos] = createSignal<RepoTree[]>([]);
  const [loadingTree, setLoadingTree] = createSignal(true);
  const [fileData, setFileData] = createSignal<ReadFileResult | null>(null);
  const [loadingFile, setLoadingFile] = createSignal(false);
  const [fileError, setFileError] = createSignal<string>();
  const [commentDraft, setCommentDraft] = createSignal<{ quote: string; initialText: string }>();
  const [submittingComment, setSubmittingComment] = createSignal(false);
  const [selection, setSelection] = createSignal<CodeSelection>();
  const [copied, setCopied] = createSignal(false, { ownedWrite: true });
  let codeEl: HTMLDivElement | undefined;
  let searchInput: HTMLInputElement | undefined;
  let viewport: HTMLDivElement | undefined;
  let copyTimer: ReturnType<typeof setTimeout> | undefined;
  onCleanup(() => clearTimeout(copyTimer));

  useHighlightToType(
    () => (fileData() && !fileData()!.binary ? codeEl : undefined),
    (draft) => setCommentDraft(draft),
  );

  let treeRequest: AbortController | undefined;

  async function loadTree(refresh = false) {
    treeRequest?.abort();
    const request = treeRequest = new AbortController();
    const threadId = props.threadId;
    const generation = client.cacheEpoch;
    const current = () => !request.signal.aborted && threadId === props.threadId && generation === client.cacheEpoch;
    setLoadingTree(true);
    try {
      const result = await readTree({ threadId }, { signal: request.signal });
      if (!current()) return;
      if (isFailure(result)) throw new Error("Could not load this folder.");
      setRepos(result.repos);
      rememberTrees(client, threadId, result.repos);
      const target = selectedFile();
      if (target?.threadId === threadId && result.repos.some((repo) =>
        repo.path === target.repoPath && repo.files.some((file) => file.path === target.filePath))) {
        // Explicit refresh also refreshes the selected file.
        if (refresh) selectedFile.set({ ...target });
        return;
      }
      const repo = result.repos.find((r) => r.files.length > 0);
      const file = repo?.files.find((f) => f.modified) ?? repo?.files[0];
      if (repo && file) openFileInPanel({ threadId, repoPath: repo.path, filePath: file.path });
      else selectedFile.set(undefined);
    } catch (error) {
      if (current()) setFileError(error instanceof Error ? error.message : "Could not load this folder.");
    } finally {
      if (current()) setLoadingTree(false);
    }
  }

  createEffect(
    () => [props.threadId, props.repositories, epoch()] as const,
    () => {
      setRepos([]);
      void loadTree();
      return () => treeRequest?.abort();
    },
  );

  const activeTarget = () => {
    const target = selectedFile();
    return target && target.threadId === props.threadId ? target : undefined;
  };

  createEffect(
    () => [activeTarget(), epoch()] as const,
    ([target, generation]) => {
      setCommentDraft(undefined);
      setSelection(undefined);
      setFileError(undefined);
      setFileData(null);
      setLoadingFile(!!target);
      if (!target) return;
      const request = new AbortController();
      const current = () => !request.signal.aborted && generation === client.cacheEpoch;
      void readFile(target, { signal: request.signal }).then((res) => {
        if (!current()) return;
        if (isFailure(res)) throw new Error("Could not read this file.");
        setFileData(res);
        if (res.binary) return;
        // Keep the text visible even if the repository or Git is slow.
        void changedLines(target, { signal: request.signal }).then((lines) => {
          if (current() && !isFailure(lines) && lines.length) setFileData({ ...res, changedLines: lines });
        }).catch(() => {});
      }).catch((error) => {
        if (current()) setFileError(error instanceof Error ? error.message : "Could not read this file.");
      }).finally(() => {
        if (current()) setLoadingFile(false);
      });
      return () => request.abort();
    },
  );

  const changedLineSet = createMemo(() => new Set(fileData()?.changedLines ?? []));
  const lineCount = createMemo(() => (fileData()?.content ? fileData()!.content.split("\n").length : 0));

  /** Opens the comment box on the selected lines. False when nothing is selected. */
  function quoteSelection(): boolean {
    const selected = selection();
    if (!selected || !fileData() || fileData()!.binary) return false;
    setCommentDraft({ quote: selected.text, initialText: "" });
    document.getSelection()?.removeAllRanges();
    return true;
  }

  async function copyFile() {
    const file = fileData();
    if (!file || file.binary) return;
    try {
      await navigator.clipboard.writeText(file.content);
    } catch {
      return;
    }
    clearTimeout(copyTimer);
    setCopied(true);
    copyTimer = setTimeout(() => setCopied(false), 1500);
  }

  // "/" finds a file and the quote key quotes the selection, unless a field has the keys.
  const shortcuts = shellShortcuts();
  if (shortcuts) {
    onCleanup(
      shortcuts.registerShortcut("/", () => {
        if (!searchInput || isEditable(document.activeElement)) return false;
        searchInput.focus();
      }),
    );
    onCleanup(shortcuts.registerShortcut(apple ? "Meta+l" : "Control+l", () => quoteSelection()));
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
        const messageId = await postMessage({ threadId: props.threadId, text });
        const folder = await resolveFolder(client, props.threadId);
        announceSent({ threadId: props.threadId, messageId, text, folder, first: false });
      }
      setCommentDraft(undefined);
    } finally {
      setSubmittingComment(false);
    }
  }

  return (
    <section
      aria-label="Files"
      data-part="files-panel"
      class="@container flex h-full min-h-0 flex-1"
    >
      <Resizable.Root autoSaveId="code-files" aria-label="File viewer and explorer" class="flex-1">
        <Resizable.Panel id="code-viewer" data-part="code-pane" minSize="240px" class="flex-col">
          <div class="flex h-12 shrink-0 items-center gap-1 px-2">
            <GoToFile
              repos={repos()}
              inputRef={(element) => (searchInput = element)}
              onOpen={(match) =>
                openFileInPanel({ threadId: props.threadId, repoPath: match.repoPath, filePath: match.path })
              }
              onLeave={() => {
                searchInput?.blur();
                viewport?.focus();
              }}
            />
            {/* The tree, and its close button, are hidden while the panel is narrow. */}
            <span data-part="narrow-close" class="flex shrink-0">
              <Button variant="ghost" icon={icons.close} label="Close panel" onClick={() => review.set(undefined)} />
            </span>
          </div>

          <Show
            when={fileData()}
            fallback={
              <div class="flex min-h-0 flex-1 flex-col items-center justify-center gap-1 p-6 text-center">
                <Show
                  when={activeTarget() && loadingFile() ? activeTarget() : undefined}
                  fallback={
                    <Show
                      when={fileError()}
                      fallback={
                        <Show
                          when={!loadingTree()}
                          fallback={
                            <p role="status" class="text-label font-normal text-ink-3">
                              Reading files…
                            </p>
                          }
                        >
                          <p class="text-row font-medium text-ink">No file open</p>
                          <p class="text-label font-normal text-ink-3">
                            Pick one from the tree, or press / to find one
                          </p>
                        </Show>
                      }
                    >
                      {(message) => (
                        <>
                          <p class="text-row font-medium text-ink">Couldn’t open this</p>
                          <p role="alert" class="text-label font-normal text-ink-3">
                            {message()}
                          </p>
                        </>
                      )}
                    </Show>
                  }
                >
                  {(target) => (
                    <p role="status" class="flex items-center gap-2 text-data text-ink-3">
                      <StatusIcon status="running" size={12} />
                      Reading {baseName(target().filePath)}
                    </p>
                  )}
                </Show>
              </div>
            }
          >
            {(file) => (
              <>
                <div data-part="file-strip" class="flex h-8 shrink-0 items-center justify-between gap-2 ps-4 pe-2">
                  <div class="flex min-w-0 items-baseline gap-3">
                    <span class="flex min-w-0 items-baseline gap-1">
                      <Show when={repos().length > 1}>
                        <span class="shrink-0 text-data text-ink-3">{file().repoName} /</span>
                      </Show>
                      <span class="flex min-w-0 text-code font-medium text-ink">
                        <FileName path={file().filePath} />
                      </span>
                    </span>
                    <span class="shrink-0 text-data text-ink-3">{languageBadge(file().language)}</span>
                    <Show when={changedLineSet().size > 0}>
                      <span class="shrink-0 text-data text-info">{count(changedLineSet().size, "changed line")}</span>
                    </Show>
                  </div>
                  <div class="flex shrink-0 items-center">
                    <Show when={!file().binary}>
                      <Button
                        variant="ghost"
                        icon={WRAP_ICON}
                        label="Wrap lines"
                        aria-pressed={wrapLines() ? "true" : "false"}
                        data-open={wrapLines() ? "" : undefined}
                        onClick={() => wrapLines.set(!wrapLines())}
                      />
                      <Button
                        variant="ghost"
                        icon={copied() ? icons.check : COPY_ICON}
                        label={copied() ? "Copied" : "Copy file"}
                        onClick={() => void copyFile()}
                      />
                    </Show>
                    <Button variant="ghost" icon={REFRESH_ICON} label="Refresh files" onClick={() => void loadTree(true)} />
                  </div>
                </div>

                <Show when={commentDraft()}>
                  {(draft) => (
                    <div class="shrink-0 px-3 pb-3">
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

                <Show
                  when={!file().binary}
                  fallback={
                    <div class="flex min-h-0 flex-1 flex-col items-center justify-center gap-1 p-6 text-center">
                      <p class="text-row font-medium text-ink">Not shown as text</p>
                      <p class="text-data text-ink-3">Binary file</p>
                    </div>
                  }
                >
                  <ScrollArea class="min-h-0 flex-1" label="File" viewportRef={(element) => (viewport = element)}>
                    <CodeView
                      content={file().content}
                      language={file().language}
                      changedLines={changedLineSet()}
                      wrap={wrapLines()}
                      codeRef={(element) => (codeEl = element)}
                      onSelection={setSelection}
                      onQuote={() => quoteSelection()}
                    />
                  </ScrollArea>
                  <footer class="flex h-8 shrink-0 items-center justify-between gap-3 px-4 text-data text-ink-3">
                    <span role="status" class="min-w-0 truncate">
                      <Show when={selection()} fallback="Select code, then type to comment">
                        {(selected) =>
                          selected().from === selected().to
                            ? `Ln ${selected().from}`
                            : `Ln ${selected().from}–${selected().to} · ${count(selected().to - selected().from + 1, "line")} selected`
                        }
                      </Show>
                    </span>
                    <span class="shrink-0">
                      {count(lineCount(), "line")}
                      {file().truncated ? " · first 512 KB" : ""}
                    </span>
                  </footer>
                </Show>
              </>
            )}
          </Show>
        </Resizable.Panel>
        <Resizable.Handle data-part="tree-divider" aria-label="Resize file explorer" />
        <Resizable.Panel id="code-explorer" data-part="tree-pane" defaultSize="192px" minSize="144px">
          <FileTree
            repos={repos()}
            loading={loadingTree()}
            selected={activeTarget()}
            onOpen={(target) => openFileInPanel({ threadId: props.threadId, ...target })}
            onClose={() => review.set(undefined)}
          />
        </Resizable.Panel>
      </Resizable.Root>
    </section>
  );
}
