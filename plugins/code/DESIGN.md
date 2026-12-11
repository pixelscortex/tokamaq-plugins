# Code

Saves the Git worktree before and after each agent turn on the client that
runs it, and shows what changed. It has no screen of its own: it adds to
chat's header and messages and fills the shell's panel. Everything is read
from the caller’s Git through caller actions. New coding threads can use a
separate worktree and branch; Code records them for the creator’s device. Without a Runner, the change
cards, branch chip and review controls stay hidden.
Paper page: `App 1:1 · Code plugin`: chat's open thread as the base, then the
screen as the app draws it with every plugin on. Nothing is drawn on top of
the artboards; the table under "What it adds to others" says which artboard
shows each part.

Choosing a subfolder starts the thread in that same subfolder inside the new
worktree. The branch chip follows the current branch or detached commit; both
can run turns. Restore acts only on this thread’s registration. Locate accepts
a moved worktree root on its original branch, including a path starting with
`~/`. Retry picks a fresh name if Git already has the reserved branch.

Closing keeps folders with ignored files, other local changes, a Git operation
in progress, or any refusal from Git. The notice gives the folder and branch.
A close from elsewhere waits for the owning Runner and shows its notice in
Chat when that Runner next processes the cleanup.

## Screens

| Screen                                                                                                                                                               | Source                                                                                      | Paper artboard              |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- | --------------------------- |
| New thread with a Git folder: worktree choice, base branch and dirty repository notice | `ui/worktree-choice.tsx` | `Code · new worktree` |
| Open thread with a missing worktree: Restore and Locate, with recovery dialogs | `ui/worktree-recovery.tsx` | `Code · worktree missing` |
| Base: chat's open thread without this plugin (a copy of `Chat · open thread`)                                                                                        | `plugins/chat`                                                                              | `Base · Chat · open thread` |
| Dedicated **Code** rail tab with Projects-with-badges sidebar (`[TK]` badge, repo count, inline `+`, rounded tree connectors, two-line agent summary + hover popover), spawned-agents block, and child-thread back chip | `plugins/code/src/client/pages/code.tsx`, `ui/code-sidebar.tsx`, `shared/project-groups.ts`, `server/projects.ts` | `Flow · Code workspace + multi-harness` (`Code workspace · projects with badges`) |
| Multi-repo header chips (`+` to attach repos) and the **Files** panel (collapsible multi-repo tree with Go to file + amber modified dots, read-only syntax-highlighted file viewer with amber changed-line gutters, click-to-open from chat, and highlight-and-type inline commenting) | `plugins/code/src/client/ui/files-panel.tsx`, `ui/thread-header.tsx`, `lib/syntax.ts`, `lib/files-state.ts` | `Flow · Multi-repo Code + Thread MCP` (`Code view · Files`) |

Not drawn yet: "Started tracking · 12 files", a binary-only change, the
panel's notes ("Reading the changes…", "No turn in this thread has changed
files yet.", the 3,000-line cut), the skipped-files notice under a reply.

When the Runner cannot read changes, the panel gives the reason. A missing or different Code build points to
Settings → Plugins; an offline or lost Runner says to reopen Tokamaq. In a browser with no Runner, the panel still
asks the member to connect a machine. Other failures name the restriction or include its kind.

## Parts it offers

The compiler generates a typed `find` function in `plugin:code/client` for its JSX elements,
including the review panel. See
`plugins/code/src/client/_generated/components.d.ts` for the generated search types.

## What it adds to others

All actions are in `plugins/code/src/client/api.tsx`.

| Target                                 | Action                                          | What is drawn                                                                 | File                                                               | Paper artboard                                                                         |
| -------------------------------------- | ----------------------------------------------- | ----------------------------------------------------------------------------- | ------------------------------------------------------------------ | -------------------------------------------------------------------------------------- |
| `chat.find("folderOptions")` | append | Worktree mode and base branch for a new Git thread | `ui/worktree-choice.tsx` | `Code · new worktree` |
| `chat.find("title", { in: "Header" })` | after                                           | Branch chip (mono, branch icon), read every 3 s while visible; missing worktrees offer recovery                 | `ui/thread-header.tsx` (`BranchChip`)                              | `Code · review panel`; also every `AI · reply` artboard                                |
| `chat.find("ThreadMenu")`              | before                                          | Layout control: "Thread only" / "Review panel" on a tray, pressed half lifted | `ui/thread-header.tsx` (`ReviewToggle`)                            | `Code · review panel` ("Review panel" pressed); `AI · reply` artboards ("Thread only") |
| `chat.find("Header")`                  | attach                                          | Mounts the review panel into the shell's `Region.Panel`                       | `ui/thread-header.tsx` (`ReviewPanelMount`), `ui/review-panel.tsx` | `Code · review panel`, `Shell · frame`                                                 |
| `chat.find("footer")`                  | append, last reply of a turn that changed files | Change card: file icon, "1 file" / "3 files", +7 −11, "open in review ›"      | `ui/change-card.tsx`                                               | `Code · review panel`, `AI · reply finished`                                           |
| `chat.find("footer")`                  | append, finished agent replies                  | Notices: skipped files over 100 MB, the hook warning                           | `api.tsx` (`SnapshotNotice`)                                       | not drawn yet                                                                          |
| `chat.find("Composer")`                | attach                                          | Nothing drawn: prunes snapshot refs of deleted threads once per connection    | `api.tsx` (`SnapshotCleanup`)                                      | none                                                                                   |

Code depends on chat and optionally on ai; it reads ai's `turns:list` to find
and number a reply's turn ("Turn 2").

## If you change X, check Y

- The change card (a `Row as="button" variant="card"` in a `density-dense`
  `surface-card` box, 32 tall, full column width; the tracking-only card is a
  plain `h-8 px-2` box): chat's
  `chat.find("footer")` gap (8) and message column (760); ai's cards above it
  are narrower (`max-w-read`).
- The worktree choice follows the folder rows in [Chat](../chat/DESIGN.md). Check
  direct and worktree modes, the singular dirty notice, a selected subfolder,
  and the empty heading added by AI.
- The branch chip (`ms-2` after the title) or the layout control: chat's
  header (`gap-2`, the title truncates, the folder chip follows the title).
  Chat's own folder chip uses the same `Chip mono` look; keep them alike.
  With a switched branch or detached HEAD, check that the chip still leaves room
  for the title. In the missing state check space for Restore and Locate alongside
  [Code Sync](../code-sync/DESIGN.md)’s version chip.
- The review panel's header (`h-12`, `ps-4 pe-2`): the shell's page header
  is also `h-12 ps-4 pe-2`, so the two lines sit level.
- Diff colours (`added`, `removed`, `diff-added`, `diff-removed`) and
  `text-code`: tokens in `packages/ui/src/theme.css`; light theme values too.
- The skipped-files list in `SnapshotNotice` (its unnamed `div`): [Code
  sync](../code-sync/DESIGN.md) hides it with `hide(code.find("div", { in:
  "SnapshotNotice" }))` when the turn's version lists skipped files, and
  shows its own list on every side instead. Naming or moving the div breaks
  that search at build time.
- The panel's default width (600) and minimum (320) belong to the shell
  (`app/src/shell/frame.tsx`); below 1280 px wide an open panel hides the sidebar.

## Primitives used

`Button`, `Chip`, `Dialog`, `Input`, `FileName`, `Icon`, `Row` (`as="button" variant="card"` for the change card), `ScrollArea`; `Region.Panel` from the SDK.

## Open questions

- Notices and the change card both append to `chat.find("footer")` with no
  `order`; which one comes first is not set on purpose in the code.
- Without ai there are no turns to read, so the change card and panel stay
  empty; the README says ai is optional but does not say what code shows then.
