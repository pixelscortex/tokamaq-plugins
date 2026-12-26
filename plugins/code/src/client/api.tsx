import { For, Show, createEffect, createSignal, onCleanup } from "solid-js";
import { isFailure, type Id, type MachineFailure, type ResultOf } from "@tokamaq/sdk";
import { after, append, attach, before, layer, useClient, useQuery } from "@tokamaq/sdk/client";
import * as chat from "plugin:chat/client";
import { normalizePath } from "../shared/project-groups";
import { api } from "../server/_generated/api";
import { lastOfTurn, oneAtATime, turnChanged, turnOf } from "./lib/changes";
import { tryOpenPathFromChat } from "./lib/files-state";
import { onRunner, rememberClient, runnerCache, runnerMissing, useRunnerEpoch, watchRunnerFocus } from "./lib/runner";
import { SyntaxSnippets } from "./ui/syntax-snippets";
import { ChangeCard } from "./ui/change-card";
import { WorktreeChoice } from "./ui/worktree-choice";
import { BranchChip, ReviewPanelMount, ReviewToggle } from "./ui/thread-header";
export { Code } from "./pages/code";

/**
 * code's window entry. Everything here is read from this computer's Git
 * through caller actions, so a window without a Runner shows none of it.
 */

/**
 * Each reply's notice, asked once per window: the footer's parts mount again
 * whenever the thread's messages change, and running a caller action for every
 * reply each time floods the connection until the server closes it.
 */
const noticesFor = runnerCache(() => new Map<string, Promise<ResultOf<typeof api.notices.forTurn>>>());

function SnapshotNotice(props: chat.MessageProps) {
  const client = useClient();
  rememberClient(client);
  const epoch = useRunnerEpoch(client);
  const [notice, setNotice] = createSignal<Exclude<ResultOf<typeof api.notices.forTurn>, MachineFailure>>(
    null,
    { ownedWrite: true },
  );
  createEffect(
    // A string, so a fresh message object for the same reply does not ask again.
    () => (runnerMissing(client) ? undefined : `${props.threadId}\n${props.message._id}\n${epoch()}`),
    (key) => {
      setNotice(null);
      if (!key) return;

      const [threadId, replyId] = key.split("\n") as [Id<"threads">, string];
      let active = true;
      const notices = noticesFor(client);
      let asked = notices.get(key);
      if (!asked) {
        const turn = turnOf(client, threadId, replyId);
        asked = turn.then((found) =>
          found
            ? oneAtATime(() =>
                onRunner(client, () =>
                  client.action(api.notices.forTurn, { threadId, turnId: found.turnId }),
                ),
              )
            : null,
        );
        notices.set(key, asked);
        if (notices.size > 256) notices.delete(notices.keys().next().value!);
        // A failure, or a reply whose turn is not listed yet, is asked again by the next mount.
        const pending = asked;
        const discard = () => {
          if (notices.get(key) === pending) notices.delete(key);
        };
        void turn.then((found) => {
          if (!found) discard();
        }, discard);
        void asked.then((result) => {
          if (isFailure(result)) discard();
        }, discard);
      }
      void asked.then((result) => active && setNotice(isFailure(result) ? null : result)).catch(() => {});
      return () => {
        active = false;
      };
    },
  );
  return (
    <>
      <Show when={notice()?.warning}>{(warning) => <p class="text-label text-ink-3">{warning()}</p>}</Show>
      <Show when={notice()?.omitted.length}>
        <div class="break-words text-label text-ink-3">
          <p>Skipped files over 100 MB:</p>
          <ul aria-label="Skipped files">
            <For each={notice()?.omitted} keyed={(name) => name}>
              {(name) => <li>{name()}</li>}
            </For>
          </ul>
        </div>
      </Show>
    </>
  );
}

export const Notices = append(chat.find("footer"), SnapshotNotice, {
  when: ({ message }) =>
    message.role === "assistant" &&
    message.status !== "streaming" &&
    !!message.author?.id.startsWith("agent:"),
});

/**
 * Removes the snapshot refs of threads deleted elsewhere (another window, or
 * while this app was closed): only the device that made them can, and code
 * has no window entry of its own, so it runs when Chat's composer first
 * mounts. Once per connection; a failed prune is retried on the next mount.
 * Draws nothing.
 */
const started = new WeakMap<object, number>();
function SnapshotCleanup() {
  const client = useClient();
  onCleanup(watchRunnerFocus(client));
  createEffect(
    () => runnerMissing(client),
    (missing) => {
      if (missing || started.get(client) === client.cacheEpoch) return;
      started.set(client, client.cacheEpoch);
      const retry = () => started.delete(client);
      void onRunner(client, () => client.action(api.hooks.prune, {})).then((result) => {
        if (isFailure(result)) retry();
      }, retry);
    },
  );
  return null;
}

export const Cleanup = attach(chat.find("Composer"), SnapshotCleanup);

function WorktreeCleanup() {
  const client = useClient();
  const pending = useQuery(api["worktree-data"].pending);
  createEffect(
    () => !!pending()?.length,
    (queued) => {
      if (!queued) return;
      let active = true;
      let timer: ReturnType<typeof setTimeout>;
      async function clean() {
        if (!active) return;
        try {
          const notices = await client.action(api.worktrees.cleanupPending, {});
          if (!isFailure(notices) && notices.length) chat.showNotice(notices.join(" "));
        } catch {
          // The pending rows stay queued until their Runner can finish.
        } finally {
          if (active) timer = setTimeout(clean, 3000);
        }
      }
      timer = setTimeout(clean, 500);
      return () => { active = false; clearTimeout(timer); };
    },
  );
  return null;
}

export const PendingWorktrees = attach(chat.find("Composer"), WorktreeCleanup);

/** The change card under the last reply of a turn, only when the turn changed something. */
export const Changes = append(chat.find("footer"), ChangeCard, {
  when: (m) => lastOfTurn(m) && turnChanged(m),
});

export const WorktreeFolder = append(chat.find("folderOptions"), WorktreeChoice);

/** The branch after the thread's title. */
export const Branch = after(chat.find("title", { in: "Header" }), BranchChip);

/** The layout control that opens the review panel, before the thread menu. */
export const Review = before(chat.find("ThreadMenu"), ReviewToggle);

/** The review panel itself, in the shell's panel region; mounted with the thread's header. */
export const Panel = attach(chat.find("Header"), ReviewPanelMount);

export const MarkdownSyntax = layer(chat.find("markdown"), (props, Original) => (
  <SyntaxSnippets text={props.text}><Original /></SyntaxSnippets>
));

export const DraftSyntax = layer(chat.find("inline-comment-quote"), (props, Original) => (
  <SyntaxSnippets text={props.quote} source={props.source}><Original /></SyntaxSnippets>
));

export const QuoteSyntax = layer(chat.find("quote-comment-snippet"), (props, Original) => (
  <SyntaxSnippets text={props.entry.quote} source={props.entry.source}><Original /></SyntaxSnippets>
));

function ChatFileLinkListener(props: { readonly threadId: Id<"threads"> }) {
  const client = useClient();
  const onClick = (event: MouseEvent) => {
    const target = event.target;
    if (!(target instanceof HTMLElement)) return;
    const code = target.closest("code");
    if (!code || code.closest("pre")) return;
    const text = code.textContent ?? "";
    if (tryOpenPathFromChat(client, props.threadId, text)) {
      event.preventDefault();
    }
  };
  document.addEventListener("click", onClick);
  onCleanup(() => document.removeEventListener("click", onClick));
  return null;
}

/** Click any inline code file path in chat to open it directly in the Files panel. */
export const FileLinks = attach(chat.find("Header"), (props) => (
  <ChatFileLinkListener threadId={props.thread._id} />
));

/** A chosen path alone does not make an old Chat thread a project thread. */
export const ProjectThreads = attach(chat.find("ThreadList"), () => {
  const projects = useQuery(api.projects.list);
  onCleanup(chat.registerThreadSurface("code", (thread) => {
    if (thread.folder?.kind !== "chosen" || thread.localFolder === "worktree") return false;
    const path = normalizePath(thread.folderOrigin ?? thread.folder.path);
    return projects()?.some((project) => [...project.repos, ...(project.repoOptions ?? []).flatMap((item) => item.localFolder ?? [])].some((repo) => {
      const root = normalizePath(repo);
      return path === root || path.startsWith(root + "/") || path.startsWith(root + "\\");
    })) ?? false;
  }));
  return null;
});
