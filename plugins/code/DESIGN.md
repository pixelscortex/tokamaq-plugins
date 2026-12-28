# Code

Saves the Git worktree before and after each agent turn on the client that
runs it, and shows what changed. The Code tab groups threads by project.
It shares Chat’s header and messages and fills the shell's panel. Git data is read
from the caller’s Git through caller actions. New coding threads can use a
separate worktree and branch; Code records them for the creator’s device. Without a Runner, the change
cards, branch chip and review controls stay hidden.
Paper page: `App 1:1 · Code plugin`: chat's open thread as the base, then the
screen as the app draws it with every plugin on. Nothing is drawn on top of
the artboards; the table under "What it adds to others" says which artboard
shows each part.

On the creator’s second device, open the thread in its original tab and use the
same **+** (Attach repository) in its header. The first explicit selection
becomes this device’s primary checkout. Once bound, **+** attaches extra
repositories. Cancel leaves it unbound. The picker never copies a path from
another device, automatically selects a checkout, or switches an existing
primary folder. Other members cannot bind the creator’s thread this way.

Choosing a subfolder starts the thread in that same subfolder inside the new
worktree. The branch chip follows the current branch or detached commit; both
can run turns. Restore acts only on this thread’s registration. Locate accepts
a moved worktree root on its original branch, including a path starting with
`~/`. Retry picks a fresh name if Git already has the reserved branch.

Closing keeps folders with ignored files, other local changes, a Git operation
in progress, or any refusal from Git. The notice gives the folder and branch.
A close from elsewhere waits for the owning Runner and shows its notice in
Chat when that Runner next processes the cleanup.

## Project membership

New Code threads carry `scope.surface = "code"` and the saved project ID, inherited
by delegated threads. A missing local binding no longer removes the thread.
With no matching project it stays readable under Unlinked project. No path is
inferred for an unlinked project. Old, unmarked threads use their original folder
to match a saved repository. Explicit Chat threads remain in Chat even in that repo.

Code uses Chat's header and open conversation, with a parent shortcut for a child.
Repository chips scroll inside the header so the title, Files toggle and menu stay
available. Code omits the duplicate folder chip. Go to file sits above the viewer;
the file tree starts at 192 px on the right. Drag the divider or focus it
and use the arrow keys. The split is saved on this device. The tree keeps
at least 144 px and the viewer keeps 240 px. Below 440 px the tree and
divider hide and the viewer fills the panel.

The tree uses 16 px monochrome icons in the row’s text colour. Repositories
and folders show an outline when closed and a raised flap when open. Each
level adds 12 px of indentation. `lib/file-icon.ts` uses rounded TS and JS
badges, an atom for TSX and JSX, an open book for README and an outline
page for unknown files. The blue M stays at the right edge. See [App 1:1 · Code & Chat components](https://app.paper.design/file/01M71V1GDSWDYPVJ0VPPF6TVNZ/Pa1K) for the shared instances.

The Files viewer and Chat use the [Lumis themes](https://docs.lumis.sh/themes)
Nightfly in dark mode and GitHub Light in light mode. Tokamaq keeps its
backgrounds. Nightfly uses violet keywords, blue functions, pink parameters,
teal types and warm yellow strings. The build generates both palettes from
the themes in `lib/syntax-theme.ts`. The worker preserves the most specific
Tree-sitter capture each theme can style, including Markdown headings, links,
lists, emphasis and inline code.

The worker parses the whole file with Lumis. Code bundles 14 languages and
loads each on first use. Opening Markdown also loads the bundled languages
named in backtick and tilde fences, including short labels like `ts` and `py`.
An unknown language keeps the theme’s raw block style.
Plain text appears immediately. For files over 200 lines, the viewer adds
coloured spans near the viewport and keeps the remaining lines as selectable
text. Highlighting waits for an active selection
to clear so quoting keeps the original range. Line numbers and changed-line
bars keep the shell colours.

The same worker colours Chat’s labelled code blocks, inline code and quoted
source. Inline code uses TSX when there is no language label. Recognised file
paths, unlabelled fences and unsupported languages keep their text colour.
Only the snippet’s own spans carry syntax colours. WebKit checks document-wide
CSS highlights even when painting unrelated text. As a reply streams in,
unchanged snippets retain their colours. When a code block grows, the
existing text stays coloured until the worker returns the updated tokens.

## Screens

| Screen                                                                                                                                                               | Source                                                                                      | Paper artboard              |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- | --------------------------- |
| New thread with a Git folder: worktree choice, base branch and dirty repository notice | `ui/worktree-choice.tsx` | `Code · new worktree` |
| A project's new thread: the message, which repositories, where it works and each one's starting branch | `ui/new-thread.tsx`, `ui/branch-select.tsx`, `ui/segments.tsx`, `lib/project-thread.ts` | `Code · new thread in a project` |
| Project settings, from a project's `…` menu, and the removal dialog | `ui/project-settings.tsx`, `ui/remove-project-dialog.tsx` | `Code · project settings` |
| Open thread with a missing worktree: Restore and Locate, with recovery dialogs | `ui/worktree-recovery.tsx` | `Code · worktree missing` |
| Base: chat's open thread without this plugin (a copy of `Chat · open thread`)                                                                                        | `plugins/chat`                                                                              | `Base · Chat · open thread` |
| Dedicated **Code** rail tab with the project sidebar (see “The sidebar”), the card beside a thread, and the child-thread back chip; delegated tasks show only in the parent reply's work (ai's Delegated group), whose Open switches this page to the child thread | `plugins/code/src/client/pages/code.tsx`, `ui/code-sidebar.tsx`, `ui/thread-card.tsx`, `ui/new-project-dialog.tsx`, `lib/agent-status.ts`, `shared/project-groups.ts`, `server/projects.ts` | `Code · sidebar, needs you` |
| Multi-repo header chips (`+` to attach repos) and the **Files** panel (resizable multi-repo tree with Go to file + blue M marks, read-only syntax-highlighted file viewer with blue changed-line gutters, click-to-open from chat, and highlight-and-type inline comments or Quote in chat) | `plugins/code/src/client/ui/files-panel.tsx`, `ui/thread-header.tsx`, `lib/syntax.ts`, `lib/files-state.ts` | `Code · review panel`, `Code · Steering across two repositories`, `AI · reply running`, `AI · reply steered` |
| One turn's changes, opened from its change card: "Turn 1 · 2 files +2 −1", the files with their counts, then plain diffs, with a close button at the top right. It is the turn's own snapshots, so later edits do not show | `ui/review-panel.tsx`, `ui/thread-header.tsx` | `Code · turn review` |

Not drawn yet: "Started tracking · 12 files", a binary-only change, the
panel's notes ("Reading the changes…", "This turn is no longer
in the thread.", the 3,000-line cut), the skipped-files notice under a reply.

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
| `chat.find("markdown")`, `inline-comment-quote`, `quote-comment-snippet` | layer | Syntax colours in replies and file comments | `ui/syntax-snippets.tsx` | `Chat · Markdown reply`, `AI · steered Markdown reply` |
| `chat.find("folderOptions")` | append | Worktree mode and base branch for a new Git thread | `ui/worktree-choice.tsx` | `Code · new worktree` |
| `chat.find("title", { in: "Header" })` | after                                           | Branch chip (mono, branch icon), read every 3 s while visible; missing worktrees offer recovery                 | `ui/thread-header.tsx` (`BranchChip`)                              | `Code · review panel`; also every `AI · reply` artboard                                |
| `chat.find("ThreadMenu")`              | before                                          | Layout control: "Thread only" / "Files panel" on a tray, pressed half lifted; neither is pressed while a turn's changes are open | `ui/thread-header.tsx` (`ReviewToggle`)                            | `Code · review panel` ("Files panel" pressed); `Code · turn review` (neither); `AI · reply` artboards ("Thread only") |
| `chat.find("Header")`                  | attach                                          | Mounts the turn review or the Files panel into the shell's `Region.Panel`     | `ui/thread-header.tsx` (`ReviewPanelMount`), `ui/review-panel.tsx`, `ui/files-panel.tsx` | `Code · review panel`, `Code · turn review`, `Shell · frame`                                                 |
| `chat.find("footer")`                  | append, last reply of a turn that changed files | Change card: file icon, "1 file" / "3 files", +7 −11, "open in review ›"; opens that turn's changes | `ui/change-card.tsx`                      | `Code · turn review`, `AI · reply finished`                                           |
| `chat.find("footer")`                  | append, finished agent replies                  | Notices: skipped files over 100 MB, the hook warning                           | `api.tsx` (`SnapshotNotice`)                                       | not drawn yet                                                                          |
| `chat.find("Composer")`                | attach                                          | Nothing drawn: prunes snapshot refs of deleted threads once per connection    | `api.tsx` (`SnapshotCleanup`)                                      | none                                                                                   |

Code depends on chat and optionally on ai; it reads ai's `turns:list` to find
and number a reply's turn ("Turn 2").

### The sidebar

Quiet unless something works or waits. It reads ai's `threads:statuses` for
every listed thread and its children; without ai every row is a quiet one.

- A project: a 16 px folder in ink, its name at 500, and `+` for a new thread
  in it. Hover or focus adds `…`: Add repository…, Project settings, Remove
  project…. Pressing the row folds it and shows how many threads it holds.
- A quiet thread: title in ink-2 and age in mono, then the model of the agent
  that ran last with its 12 px mark. 48 px, no done icon. A thread no agent ran
  in is one 32 px line.
- The second line ends with what the thread made: +12 −3, "2 new files" or
  "Merged". A thread in the original folder shows that folder's branch instead,
  so a branch there means the thread is not isolated. Git is read again only
  after a message, or when a turn starts or ends.
- A running thread: spinner, title in ink, elapsed time, and a second line with
  its agent's 12 px mark, what it is doing and how many agents work for it
  ("✳ Running a command · 2 agents"). 48 px. A waiting thread's second line has
  the mark too. A failed thread has the red icon.
- "Needs you", above the projects only while something waits: threads and child
  threads whose question this device can answer. A thread leaves its project
  while it is there. A question on another device stays in the project as
  "Waiting for an answer".
- Five threads per project, plus any that work or are open; "Show 9 more" opens
  the rest. "New project" follows the last project.
- An open child thread marks its parent's row.
- The card (352 px, card tone, `side="right"`) opens on hover or keyboard focus:
  title, agent mark, model, then one row per child agent or helper. Up
  to four, or every working one; "4 more finished" opens the rest. A child's row
  opens its thread. Under a line, every repository with its state (counts, "No
  changes", "Merged", "Original folder", "Worktree removed", "Setup failed") and
  its branch, which copies when pressed.

Code's turn hook asks the agent to name a thread whose automatic title is
longer than five words (`chat/threads:name`), so rows stay short.

Point at a thread’s row and press the archive button that takes the place of its age, or
choose **Settle** from the open thread’s actions, to move it to **Settled**
below the projects. A working thread has no button on its row. **Reopen** returns it to its project. Delegated conversations
stay with their parent. A pending question stays in Needs you. Settling also
runs the project's cleanup command and removes the thread's worktrees, with those of its
delegated tasks, when everything is committed. Otherwise they stay and a notice says why.
Installed packages and build output that Git ignores do not count; other ignored files, such
as `.env`, do. **Reopen** brings the worktrees back and runs the setup command again. With
**Clean up when settled** off in Code's settings, and for kept worktrees, the header of a
settled thread offers **Clean up worktree** with a separate confirmation. The branch, commits
and conversation always stay.

### Worktrees in a project

A new thread offers the repositories of the last one. Each chosen repository gets its own
worktree, side by side in one folder and on one branch name, from the branch chosen here,
else the project's, else the repository's main branch. The branch menu lists `main` (this
computer's) and `main (origin)`, which is fetched first; when that fails the thread does not
start and the reason shows above the repositories. **Original folders** works in
place. Uncommitted changes stay where they are, and the row says so. A folder without Git
or without a commit is used where it is. The project's setup command runs before the agent
starts; when it fails the thread starts anyway and the agent is told. The agent names the branch
(`worktrees:nameBranch`) before its first push, following the project's rule.

### Remote repositories

A project names its repositories by `owner/repo`, a Git address or a folder. For the first two
Tokamaq keeps its own copy under `repos/` in the worktree folder (else its data folder), shared
by every project, and starts threads from `main (origin)`. Rows show `owner/repo`; the copy's
path is in the tooltip. A thread that uses one always gets worktrees, so the
worktrees/original choice is hidden. A deleted copy is made again when a thread starts.

- **New project** and **Add repository…** (project menu, new-thread form, project settings)
  share one field, "owner/repo or a Git address", with **Local folder…** beside it on the
  desktop. A full path can be typed too. "Getting owner/repo…" shows while the dialog waits;
  a failure stays in the dialog in red.
- Project settings: a folder whose origin is known has **Use remote**, which replaces it with
  the copy and keeps its setup command and older threads. The folder is not touched.
- **Stored in** shows where worktrees and copies go; **Change folder…** opens Code's settings.

## If you change X, check Y

- Project settings' column and field sizes: [Plugin settings](../settings/DESIGN.md)
  uses the same ones. `contracts/settings.ts` is a copy of that plugin's contract.

- Check syntax colours on both themes in Files, in Chat’s Markdown and in
  steered AI replies. Open Markdown first and check labelled code blocks.
  Verify copying, file links and quoting a selection.

- The sidebar's status words and icons: ai's `threads:statuses` supplies the
  activity, and Chat's list draws the same states with `ThreadStatusSlot`. Keep
  running, needs you and failed alike in both; Code alone hides done.
- The change card (a `Row as="button" variant="card"` in a `density-dense`
  `surface-card` box, 32 tall, full column width; the tracking-only card is a
  plain `h-8 px-2` box): chat's
  `chat.find("footer")` gap (8) and message column (760); ai's work and cards
  above it run the same 760 column.
- The worktree choice follows the folder rows in [Chat](../chat/DESIGN.md). Check
  direct and worktree modes, the singular dirty notice, a selected subfolder,
  and the empty heading added by AI.
- The repository chips or the layout control: chat's
  header (`gap-2`, the title truncates, the folder chip only appears in Chat).
  Chat's own folder chip uses the same `Chip mono` look; keep them alike.
  With a switched branch or detached HEAD, check that the chip still leaves room
  for the title. In the missing state check space for Restore and Locate alongside
  [Code Sync](../code-sync/DESIGN.md)’s version chip.
- The Files panel: keep the root transparent so the shell’s inset hairline
  stays visible around the panel. Keep search level with the tree heading.
  When the tree hides, keep the close button beside search. Check that icons
  leave the filename and M aligned in deeply nested rows.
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

`Button`, `Chip`, `Command`, `Kbd`, `Menu`, `StatusIcon`, `Dialog`, `Input`, `FileName`, `Icon`, `HoverCard` (ui-sdk), `Row` (`as="button" variant="card"` for the change card), `Resizable`, `ScrollArea`; `Region.Panel` from the SDK.

## Open questions

- Notices and the change card both append to `chat.find("footer")` with no
  `order`; which one comes first is not set on purpose in the code.
- Without ai there are no turns to read, so the change card and panel stay
  empty; the README says ai is optional but does not say what code shows then.
