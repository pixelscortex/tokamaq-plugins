# Chat

Threads, messages, the composer and the folder a thread works in. Chat knows
nothing about agents or code; `ai` and `code` add to its parts.
Paper page: `App 1:1 · Chat plugin`.

Folder checking and resolution, and deletion with machine cleanup, use caller
actions. A browser without a Runner can store a chosen path as typed and delete
threads through the server mutation.

The creator can run a turn, as can a member with a folder supplied through
`memberFolders` for this thread on this device. The server checks this when
queuing and beginning a turn, and refuses a member's forged folder when
beginning it. Without a supplied folder, a member's message stays plain chat.

Unsent composer text and the selected folder for a new thread stay on this device
across reconnects and restarts, separately for each account and workspace. Chat keeps
the new draft and the 100 most recently edited thread drafts. Clearing a draft removes
it; sending removes it only if its text is unchanged.

## Conversation surfaces

Chat and Code use the same `ThreadHeader` and `OpenThread` components. That keeps
drafts, scrolling, title actions, comments, composer and plugin slots together.
A plugin registers its scope with `registerThreadSurface`. Its threads and children
leave the Chat list while it is available. If absent, Chat still shows the history.
The scope stores an identifier, never the folder. It controls navigation, not access.
See [App 1:1 · Code & Chat components](https://app.paper.design/file/01M71V1GDSWDYPVJ0VPPF6TVNZ/Pa1K) for the shared avatar and repository chips.

## Screens

| Screen                                                             | Source                                                                    | Paper artboard               |
| ------------------------------------------------------------------ | ------------------------------------------------------------------------- | ---------------------------- |
| New thread: icon, "Start a conversation", folder choices, composer | `plugins/chat/src/client/pages/chat.tsx` (`NewThread`), `ui/empty.tsx`    | `Chat · new thread`          |
| Choose a folder: missing desktop build | `ui/empty.tsx`, `lib/runner-failure.ts` | `Chat · choose folder, build missing` |
| Open thread: header, messages, composer                            | `pages/chat.tsx` (`OpenThread`), `ui/message.tsx`, `ui/thread-header.tsx` | `Chat · open thread`         |
| Child thread: “Started by” and the parent thread’s title under its own title | `pages/chat.tsx`, `ui/thread-header.tsx` | `Chat · delegated thread` |
| Thread menu open (Rename, Archive, Delete thread)                           | `ui/thread-header.tsx` (`ThreadMenu`)                                     | `Chat · thread menu`         |
| Thread list in the sidebar ("New thread ⌘N", then threads)         | `ui/thread-list.tsx`                                                      | shown on every chat artboard |
| Highlight-and-type inline commenting & collapsible `1 comment` card | `ui/inline-comment.tsx`, `lib/quote-comment.ts`, `ui/message.tsx`         | `Flow · Multi-repo Code + Thread MCP` (`Thread · Highlight & inline comment`) |
| Markdown reply with a scrollable table and copyable code | `ui/markdown.tsx`, `styles.css` | `Chat · Markdown reply` |

Not drawn yet: the composer with text in it (Send filled), the delete dialog, a failed or
stopped reply line ("Stopped · by Ari", "Failed · …"), and a queued message
(dashed box). Cancelling a queued message shows "Stopped" without a name.

On desktop, “Choose a folder…” uses the native folder picker when available.
Cancelling keeps the current choice. “Type a path…” opens the same dialog
used on browsers and older desktop builds. Both paths use the same check.
Picking a recent folder or “No folder” clears a previous picker error. Recent
folders show the exact folder selected for a worktree thread, including a
repository subfolder. If deletion keeps the worktree, the composer notice gives
the folder and branch. For a deletion from another device, the notice appears
when the owning Runner processes it.

The folder dialog reports invalid paths and missing folders inline. A missing or mismatched local build says
“This computer doesn’t have this server’s Chat build. Install it in Settings → Plugins.” An offline or lost Runner says
“The Runner on this computer isn’t reachable. Reopen Tokamaq.” Other failures name the restriction or include its kind.
A browser with no Runner still accepts the full path as typed. Opening a thread folder and cleaning up during deletion
use the same Runner messages when they fail. A stored folder is opened only on the device that recorded it.

A child thread’s parent line sits under the title. Titles taken from the first
message omit control and bidirectional formatting characters. The branch chip and thread
menu keep their places in the header. The child uses the ordinary timeline
and composer and can be continued after its first turn.

A delegated child's first prompt was written by the parent agent, so it is
signed by it: the message stores `delegatedBy` (`agent:<id>` and the agent's
name as its reply header shows it, set only through `threads:startTask`), and
its header reads "Gemini 4 Neon · delegated" in mono with no avatar; `ai` adds
the agent's mark in front. The person stays its author, so turns and
permissions work as before. In a fresh agent session's history the prompt is
named "Gemini 4 Neon (delegated for Sam)".

`showThread` opens a thread in chat and tells pages that follow it through
`onShowThread`; Code's page opens its own child threads this way.

## Parts it offers

The compiler generates a typed `find` function in `plugin:chat/client`.
See `plugins/chat/src/client/_generated/components.d.ts` for all available names.
These are the searches used by the starter add-ons:

| Search                                 | File                   | What goes there                                                                                  |
| -------------------------------------- | ---------------------- | ------------------------------------------------------------------------------------------------ |
| `chat.find("top")`                     | `ui/composer.tsx`      | Permission card inside the top lane.                                                             |
| `chat.find("box")`                     | `ui/composer.tsx`      | Agent row after the prompt box.                                                                  |
| `chat.find("SendButton")`              | `ui/composer.tsx`      | Stop and, when available, Stop and send in place of Send.                                                                           |
| `chat.find("folderOptions")` | `ui/empty.tsx` | Code’s worktree, base branch and dirty repository choices below the folder picker. |
| `chat.find("heading")`                 | `ui/empty.tsx`         | Agent heading when an agent is available; chat supplies the default.                             |
| `chat.find("header")`                  | `ui/message.tsx`       | Agent reply header in place of the author line.                                                  |
| `chat.find("body")`                    | `ui/message.tsx`       | Cards for replies, steered text when needed, and actions and an editor for the author of a queued message. |
| `chat.find("footer")`                  | `ui/message.tsx`       | AI activity after the latest message, then the change card and notices.                                                       |
| `chat.find("status")`                  | `ui/thread-list.tsx`   | `ThreadStatusSlot` reserves a 16 px lane before the title in Chat, empty without a turn. |
| `chat.find("agent-mark")`              | `ui/agent-mark-slot.tsx` | `AgentMarkSlot`: an agent's mark in another plugin's list, such as Code's thread card. Empty without ai. |
| `chat.find("detail")`                  | `ui/thread-list.tsx`   | Agent, model and optional profile code in the second line; helper rows after it.                 |
| `chat.find("title", { in: "Header" })` | `ui/thread-header.tsx` | Branch chip after the title.                                                                     |
| `chat.find("ThreadMenu")`              | `ui/thread-header.tsx` | Review toggle before the menu.                                                                   |

`code` attaches cleanup to the `Composer` render function and the review
panel mount to the `Header` render function. Their lifetimes follow those
instances even if a placement changes an element inside them.

Other hooks (not drawn): `holdSend` turns Send off in a composer, `onSent`
announces each Send, `onDraftSubmit` handles a draft before Send, and
`onFolderStart` can start a thread in a prepared folder before that announcement.

Chat's server exposes `stageMessage`, `editStagedMessage`, and
`deliverMessage` to plugins. Editing replaces only the text of a message
still queued, by its author, and requires nonempty text. Delivery sets the
message's display time. A plugin can supply a reason when writing a cancelled
reply; Chat shows it after “Stopped ·”.

Chat fills the shell's `Region.Sidebar` (thread list) and `Region.Header`
(thread header) from `pages/chat.tsx`.

## What it adds to others

| Target                 | What                                                                      | File                        | Paper artboard                                                               |
| ---------------------- | ------------------------------------------------------------------------- | --------------------------- | ---------------------------------------------------------------------------- |
| Shell `sidebar` region | The thread list                                                           | `pages/chat.tsx`            | every `Chat ·` artboard                                                      |
| Shell `header` region  | The open thread's header; the page title "New thread" or the thread title | `pages/chat.tsx`            | `Chat · open thread`, `Chat · thread menu`; the title on `Chat · new thread` |
| Shell rail             | Its view mark                                                             | `lib/icons.ts` (`chatIcon`) | every `Chat ·` and `Shell ·` artboard                                        |

The composer text area grows to 25% of the window height or 216 px,
whichever is smaller. Longer drafts scroll inside the field. Attachments,
Send and the agent row stay outside the scroll area. See Chat · long draft.

In local Chat and Code threads, paste or drop PNG, JPEG or WebP files. Each
saved image has a removable 56 px thumbnail above the text. Draft thumbnails start
16 px from the top and start edges of the card, with 8 px between images.
The 56 px square crop has an 8 px radius, a 1 px inset hairline at 20% ink
and a 12 px gap to the text line. A 20 px `surface-band` remove disc with
an `edge` hairline sits 4 px inside the top end corner. Its circular 32 px target
extends 2 px beyond that corner. The disc inverts on hover. Loading and
missing images reserve the same space. Send waits for
saving and accepts images alone. During a running turn images queue for the
next turn. Sent images keep their proportions above the message. Open one
to view its dimensions, zoom or switch images in the right-side dialog.
At 768 px or narrower the viewer fills the window. Escape closes it.
See App 1:1 · Chat plugin, Chat · image draft and Chat · image viewer.

The Runner resizes large images to fit a message and keeps them in the local
user's private chat-images folder. Drafts and messages store image IDs.
Removing an attachment from a draft leaves the local file in place. Other
devices show an unavailable state. Videos up to 100 MiB (MP4, MOV or WebM)
still use temporary paths and transfer in chunks without transcoding. Dropping
other non-empty files up to 100 MiB each anywhere on the composer adds
editable local paths to temporary copies, one per line.

The thread actions menu includes **Archive**. Archived threads leave the active
list and appear under **Archived** with a count. Open one and choose **Unarchive**
to bring it back. The creator controls this shared state. Messages, folder links
and the original activity time stay intact. Brainstorm claims its board threads
while loaded, including delegated children.

### Markdown replies

Sent messages, replies and Markdown previews are set in Source Serif 4 (`--font-read`, in
`@tokamaq/ui`) at 17/26 in `ink-2`. Bold and headings sit halfway between `ink-2`
and `ink`. An app without the font falls back to the system serif. Prose fills
the 760 px thread, as wide as the composer. Sent text, steers and
comment cards take the same style from `.tokamaq-prose`; the composer stays Geist.

Blocks sit 16 px apart. A heading has 28 px above it and 8 below, at weight 600:
22/28 for level 1, 20/26 for 2, 18/26 for 3 and body size from 4. A paragraph
of only bold text (not a sentence ending in `.` or `!`) is drawn as a section title: 20/26,
or body size when the reply also has real headings of level 1 to 3. Lists use 8 px between
entries. Quotes use a 2 px rule and links use the brand text tone.

Tables use the body's size with a soft hairline under every row, no fill or
frame, and 10 px above and below the text. Cells wrap; a table that still does
not fit scrolls sideways. Right-aligned columns use tabular numbers. Code keeps
the hover tone and 12 px corners, scrolls sideways and offers Copy when the fence closes.

## If you change X, check Y

- Code uses the Files viewer’s Nightfly and GitHub Light colours for inline
  code, labelled fences and quoted source. TanStack Markdown parses a streaming
  reply as a document. Chat keeps unchanged blocks mounted so a selection
  or syntax colour survives the next chunk. Check `Chat · Markdown reply`,
  quote selection and copying when the markup changes. Without Code, Chat
  keeps plain text.

- The composer's edges: the tray (`#1E1E1E`) and the box inside it (a card, `#282828`)
  each carry the soft hairline `inset-ring-edge-soft` (ink at 12%), the resting-surface
  edge from the shell's tone ladder (Tokamaq `design/shell.md`, Tones and hairlines). It
  needs a Tokamaq build with `edge-soft`; without it the ring draws nothing.
- The composer tray (`nest-lg/1 surface-tray`, gap 4) or the box padding
  (`py-3 ps-2 pe-3`, plus the input's own `ps-2`): `ai` agent row (4 px start padding aligns the first
  icon with the message text), `ai` permission card (`ps-3 pe-1` on the tray), `ai`
  Stop button (same size as Send) and its draft action, Stop and send. `ai`'s agent picker opens its popover 8 px above
  the tray, aligned to its start: it finds the tray as the agent row's parent, so the
  row must stay a direct child of the tray.
- The composer tray's picker and Send hold: check [AI](../ai/DESIGN.md) and
  [AI Profiles](../ai-profiles/DESIGN.md) for picked, unpicked, unavailable and no-profile
  states. The first Send stores the thread before a plugin can start a turn.
- The message column width (`max-w-thread` 760, `px-8`) or the composer
  column: the message text, `code` change card, `ai` work (spine, live head,
  Delegated group, summary line) and cards all run the full 760 column, as
  does the new thread's composer (same column on purpose; Paper "Flow · AI
  turns & delegation (proposal)").
- `Message` spacing (`gap-2`, `pb-12`) or the header height (`h-5`): `ai`
  reply header (also `h-5`), `ai` cards (`pt-2`, relies on the 8 px gap),
  `code` change card and notices in `footer`.
- The body's text style or the author line (avatar, name): `ai` layers over the
  body of a steered reply and draws each steer as the person's message with
  the same classes (`plugins/ai/src/client/ui/turn-steers.tsx`). The queued
  editor keeps chat's body and its dashed outline.
- `ThreadRow` box (`min-h-8`, `px-row`, `py-1`) or the lead lane (`w-4`):
  `ai` status icon, detail line and helper rows (half rows start at the title edge). Check the
  [AI Profiles](../ai-profiles/DESIGN.md) code beside agent and model, including idle rows.
- The thread table or `threads:start`: AI Profiles uses a typed thread reference
  and a mutation hook to inherit the last profile on the first Send.
- The header layout (`gap-2`, chip after the title, `flex-1` before the menu):
  `code` repository chips and layout control. If the `Header` render
  function changes, check the review panel mount in the shell's panel region.
- The empty folder choices: check [Code](../code/DESIGN.md) below the choices
  for new worktree and direct folder modes; keep the agent heading above both.
  Check that picking a recent folder or “No folder” clears the picker error and
  that a kept worktree is reported in the composer.
- The empty state heading style (`text-read font-semibold`): `ai`
  changes the text through `Original` and inherits the heading markup and style.
- Removing or renaming any part: every action on it in `ai` and `code`
  breaks at build time; update `design/ai.md` and `design/code.md`.

## Primitives used

`Button`, `Avatar`, `Chip`, `Dialog`, `Icon`, `Kbd`, `Menu`, `Row` (its
button form, `as="button"`, for "New thread" and the folder choices), `RowList`,
`rowVariants`, `ScrollArea`, `StatusIcon`, `Textarea` (dialog only; the
composer uses the bare ui-sdk textarea), the `surface-*`, `nest-*`,
`density-*` and `focus-ring` utilities.

## Open questions

- The README's component table lists `chat.find("tools")`, but no plugin fills it yet.
- `chat.find("avatar")` comes from the `<Avatar>` tag's name (a tag publishes its
  own name), not from a `part`; replacing it also needs care with the header's
  `h-5` line. No plugin acts on it yet.
