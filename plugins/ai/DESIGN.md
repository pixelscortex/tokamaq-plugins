# AI

Lists agents in the AI tab and puts agent controls into chat threads. Agents (`claude`, `codex`, `antigravity`) give it only data
(name, mark, models, reports) through the `agent` contract.
Paper page: `App 1:1 · AI plugin`: chat's open thread as the base, then each
screen as the app draws it with every plugin on (code's branch chip, layout
control and change card show too). Nothing is drawn on top of the artboards;
the table under "What it adds to others" says which artboard shows each part.

The creator can run a turn, as can a member with a folder supplied through
`memberFolders` for this thread on this device. The server checks this when
queuing and beginning a turn, and refuses a member's forged folder when
beginning it. Without a supplied folder, a member's message stays plain chat.

One turn holds a thread at a time. Anyone who can run in the thread can queue
a message. The queue follows send order across members; each turn starts on
its sender's device. The sender can edit or cancel their queued message from
any of their devices. Edits keep its place; a queued message cannot be empty.
Only the sender can steer a running turn, from the window that runs it.
If another member sends while a turn runs, their message joins the queue.

The running reply stays in one place. On the producing device its text follows
the Runner's committed draft, including while the workspace is slow. Other
devices see only the text the workspace has accepted. If the Runner loses
its connection for 45 seconds, it stops the action. Once Chat marks the turn
interrupted, every window shows the accepted text, even if the local draft had
gone further. A permission answer belongs to the window that started the turn.

Anyone who can see the thread can stop its active turn, even without a folder.
The first Stop records who asked; the Runner checks for it while the turn runs.
Delegated tasks appear with the parent reply’s work, never as a separate block
at the top of the thread. While the parent runs they hang off its spine as a
"Delegated · 3 runs of 2 tasks" group: one card per run with its status icon,
the task's title (the prompt's first line), the child's agent and model
("Codex 6.3 Astra"), the step it is on or why it ended, its time and usage,
"Retry 2" for a task the parent ran again, its last two steps while it runs,
and Open, which shows the child thread once it exists (also on Code's page).
Once the parent ends, each task keeps one quiet half row with "1 retry" and
its total time. An unfinished child stops when its parent turn ends.

The child thread's first prompt is signed by the parent agent: chat keeps the
person as its author but stores `delegatedBy`, draws "Gemini 4 Neon ·
delegated" in its header, and ai puts that agent's mark where the person's
avatar would be. The child agent's prompt starts with a note that the parent
agent wrote the brief on the person's behalf.
After all before hooks succeed, optional turn hook notes add context to the
agent's prompt without changing the chat message.

All three delegation tools must be enabled for the running turn’s MCP session.
The window cannot call these actions directly. The SDK does not identify the
calling plugin, so another installed plugin acting for the member in that thread
can call the actions when the turn has an enabled session. Installed plugins are
trusted code the person chose to install.

If MCP is enabled but cannot start a session, the agent can still run. The
turn returns a notice for the composer without including raw transport errors.
An absent or disabled MCP plugin needs no warning.

After hooks still run if Stop reaches a running agent. The reply ends with
“Stopped · by Ari”, also when the sender stops their own turn. Cancelling
a queued message shows just “Stopped”. The Runner gives the agent three
seconds after sending Stop, then ends that turn’s programs. If the turn
survives escalation, the running window offers Force stop as a fallback.

While a turn runs, a member who can run here can use “Stop and send” to
stop it and put their draft at the front of the queue. If the thread becomes
free in the meantime, the draft queues in ordinary send order. Escape and
Force stop stay in the window that runs the turn. Other windows get Stop
only, disabled as “Stopping…” once somebody asks.

An agent plugin can use a managed client on the sender's device. Managed
Claude, Codex and Antigravity run a dedicated CLI in a persistent, owner-only folder
Tokamaq owns for that member, free of personal settings, hooks, memory,
skills and MCP servers. Each agent is chosen per device in the agent picker
("Managed by Tokamaq" or "My own setup"). A person with no remembered choice
for an agent on this device gets managed; a person who already used that agent
on this device keeps their own setup until they switch. Delegated children use
the same device choice. Discovery reports a missing managed login and never
falls back to the person's own setup; see
[Managed Claude](../claude/DESIGN.md#managed-claude),
[Managed Codex](../codex/DESIGN.md#managed-codex) and
[Antigravity](../antigravity/DESIGN.md).

## Screens

The AI rail view (`src/client/ui/agents-page.tsx`, Paper: AI · Agents) lists
agents on this machine. Its 16px icon pairs a four-point sparkle with a smaller
one at the top right. Each row shows the provider mark, setup, CLI version
and account state. Check for updates asks each managed provider for its stable
release. Install and Update apply only to the selected managed copy. Each download
locks its own row and shows Installing… or Updating…; other agents can download
at the same time. Check for updates waits until the downloads finish. A personal
CLI is never updated here. Windows x64 and arm64 offer managed Claude and Codex
alongside personal setups. The setup switch and sign-in controls share the
picker's state.

The other screens are chat screens with ai's parts in them. The client draws them
when the caller has a Runner. Caller actions discover agents, run turns and handle controls.
The agent row says “Checking agents…” while the thread’s profile can still change
which agents are available. Send and Enter keep the draft intact until the thread’s
settings and agent check are ready, even before a chip appears. If the desktop
check fails, “Couldn’t check agents.” and Retry replace the picker. Retry only checks
availability. An empty result allows plain chat. A turn start with no Runner
in a browser says “Connect a machine to run this.” A missing desktop AI build points to
Settings → Plugins; an offline or lost Runner says to reopen Tokamaq. Turn controls and
permission questions also show the reason when the Runner cannot act.

| Screen                                                                                         | Source                                                              | Paper artboard              |
| ---------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- | --------------------------- |
| Base: chat's open thread without this plugin (a copy of `Chat · open thread`)                  | `plugins/chat`                                                      | `Base · Chat · open thread` |
| New thread: agent heading when an agent is available, agent row                                | `plugins/ai/src/client/api.tsx`, `ui/agent-row.tsx`                 | `AI · new thread`           |
| Checking the agent catalog for this thread’s profile | `ui/agent-row.tsx` | `AI · checking agents` |
| Slow start or a model list that could not load | `ui/agent-row.tsx` | `AI · agent slow to start`, `AI · models could not load` |
| Agent picker open: one popover above the new thread's composer                                 | `ui/agent-picker.tsx`                                               | `AI · picker open`          |
| Reply while the turn runs: the work beneath the latest message (earlier-steps fold, last three steps, helpers), the live head (icon, verb · detail, the turn's clock, chevron to every step), two lines of live thinking while it thinks, Stop, thread status | `ui/reply-work.tsx`, `ui/steps.tsx`, `ui/turn-controls.tsx`, `ui/thread-status.tsx` | `AI · reply running` |
| Reply after the turn: reply header, one summary line "Thought 14s · 6 actions · 2 delegated" with the total time, half rows per delegated task, text, tasks, plan, usage (own + delegated) | `ui/reply-header.tsx`, `ui/reply-work.tsx`, `ui/delegated.tsx`, `ui/reply-cards.tsx` | `AI · reply finished` (artboard 4) |
| Parent reply delegating: the Delegated group on the spine, one card per run, "Waiting · on Codex 6.3 Astra" in the live head | `ui/delegated.tsx`, `ui/reply-work.tsx` | `AI · delegated tasks` (artboard 2) |
| Thinking and every step opened from the summary line; Tasks card with its segmented bar; "Needs you" in the live head | `ui/reply-work.tsx`, `ui/reply-cards.tsx` | `AI · reply opened` (artboard 3) |
| A delegated child's first prompt, signed "Gemini 4 Neon · delegated" with the parent agent's mark | chat's `ui/message.tsx`, `ui/reply-header.tsx` (`DelegatedMark`) | proposal Notes, "04 · Child thread header" |
| Reply with steers: each follow-up drawn where it arrived, as the person's message, with the work done before it settled above it | `ui/turn-steers.tsx`, `lib/steers.ts`, `lib/work-range.ts` | `AI · reply steered`        |
| Permission question on the composer (Ask first): the amber "Needs you" band, lock, "Neon wants to run" and the command, then Cancel 4, Decline 3, Always allow this session 2, Approve 1 | `ui/permission-card.tsx` | `AI · permission question` (artboard 3) |
| Another member's turn runs: "Messages wait for Sam's turn" in the agent row, Stop in this window | `ui/agent-row.tsx`, `ui/turn-controls.tsx` | `AI · waiting for another member` |
| Stop and send beside Stop, with a draft in the composer | `ui/turn-controls.tsx` | `AI · stop and send` |
| A queued message with Edit and Cancel | `ui/queued-message.tsx` | `AI · queued message` |
| The queued message's inline editor (Save, Discard) | `ui/queued-message.tsx` | `AI · queued message, editing` |
| Stop pressed in another member's window: "Stopping…" in the row and on the button | `ui/agent-row.tsx`, `ui/turn-controls.tsx` | `AI · stopping from another window` |
| The stopped reply ending "Stopped · by Ari"; a cancelled queued message keeps "Stopped" | chat's `ui/message.tsx` (the ending line), with the reason ai stores | `AI · stopped by another member` |

Not drawn yet: the thread list after several turns (its status icons show on the other artboards), the agent row's lines ("Codex isn't installed.", signed out,
"Only Sam can run the agent here"), the picker over an open thread or with a second agent, a
pending steer, the expired question line, and "Force stop". The two-member
artboards were captured with Code Sync, since removed. A second member can run
the agent again when a plugin provides Chat's `memberFolders`.

### The turn's work

Drawn from the page "Flow · AI turns & delegation (proposal)" (Paper file
"Tokamaq — Directions"). Every part of the work runs the thread column (760,
`max-w-thread`), as the composer, chat's reply text and the Tasks card do.

- **Spine** (running only): a 2 px `edge-soft` line in a 16 lane below the latest message, ending at the live head. Rows on it start 24 in: a fold
  for earlier steps ("··· 3 earlier steps"), then the last three finished
  steps (`turns:replies` sends them only for a running turn). Step rows are 24
  tall: kind icon, a 64-wide past verb ("Read", "Ran"), what it touched in
  mono, and its detail or time. With delegated tasks the turn's own work folds
  into "Thought 9s · 6 actions" instead.
- **Live head**: 32 tall on the spine. Its order: a question ("Needs you · to
  run" with the command, amber lock), Stop asked ("Stopping"), the running
  step ("Running · pnpm build", detail in mono), children still working
  ("Waiting · on Codex 6.3 Astra"), then "Thinking · <the agent's latest bold
  headline>", "Writing" or "Working". The turn's clock and a chevron that
  opens every step follow.
- **Live thinking**: while the agent's latest output is thinking, the last
  ~320 characters of it (cut at a word, after its latest headline) show as two
  lines under the head, both fully visible with no fade at the top, the newest
  words fainter. Short text starts on the first line; longer text drops whole
  lines from the top. The same for every agent. The server keeps `thinkingMs`
  (thinking stretches between reports, at most 5 s each, ended by text or a
  step) and `lastOutput`.
- **Summary line** (ended): "Thought 14s · 6 actions · 2 delegated" in
  `text-label`, the first part in `ink-2`, the total time on the right; it
  opens to the whole thinking and every step, read only while open.
- **Motion**: rows and cards ease in from 4 px below (`starting:`), the live
  thinking grows and fades, collapsibles grow to their measured height
  (`MotionPanel`). All of it is `motion-safe`; with reduced motion everything
  simply appears.
- **Steers**: a steer closes the work above it. The steps, thinking, helpers and
  delegated tasks from before it settle into a summary line under that
  message's text, with that stretch's own time. Below the steer the agent's
  header and the live head start over ("Working"), and only new steps join them.
  While a step from before the steer still runs, the live head says "Waiting for"
  and names it, so it has one spinner, never a second one above the steer. The live head keeps the
  whole turn's clock. Steers recorded before this kept no position for their
  work, so those replies still show it all at the end.
- **Step names**: the same for every agent. Codex reads and searches through
  the shell, so a command that only does that shows as "Read" or "Searched";
  MCP tools read "server: tool".
- **Commands**: a command its agent described (Claude) shows that sentence in
  place of the verb, in the row and the live head. Otherwise the row names what
  runs, "Ran · git fetch, bun run test": program names and their own command,
  never arguments, paths or output, because everyone in the thread sees steps.
- **Usage** (ended only, since Codex counts while it runs and Claude does not):
  the agent's own, then "+ 112k in · 5.0k out delegated" when its
  children reported usage.

### The agent picker

The agent row holds one picker. Its tones, hairline, search and icons come from the owner's
page "Flow · Contrast + agent picker (proposal)" (artboard "2 · Proposed"; icons on "3 ·
Tokens", Picker icons). Its layout follows the flow the owner pointed to (an agent rail, one
agent's models, the levels beside them), drawn with Tokamaq's own menu. The extra column
is supplied by [AI Profiles](../ai-profiles/DESIGN.md).

- **Closed chip** (`PickerChip`): the agent's mark, the model, the effort meter and its
  level ("Opus 5.5 ▂▄▆ High"), then ⇅; no dots between them. It is the standard ghost
  `Menu.Trigger` (32 tall, fills while open). A missing or signed-out agent shows only its
  name; the row's line says why. Screen readers read "Agent: Claude · Opus 5.5 · High".
- **At a glance** (`Glance` in `agent-row.tsx`): after the chip, the thread's access level
  as quiet `text-ink-2` text with its icon in `ink-3`, 32 tall. It only shows; the picker
  changes it. Left out while the agent cannot answer.
- **Icons** (`ui/picker-icons.tsx`, 14 px, text colour): Effort is four rising bars, a
  level filling its share (four levels fill one to four), empty bars at 20%; Speed is a
  bolt; Access is an open lock for Full access and a closed one for Ask first.
- **Popover**: opens 8 px above the composer tray, aligned to its start (the anchor is the
  agent row's parent). It is the standard `Menu.Content` card (padding 4, radius 12), 512
  wide, parts 4 apart, and the same height whichever agent shows. In a window narrower than
  that it is as wide as the window allows and the model column gives way.
- **Search** (`PickerSearch`, top of the card): a borderless field, 32 tall, a 14 px search
  mark and "Search models" in `ink-3`, then a 1 px `edge` hairline. Focus moves to it as the
  popover opens. Typing lists the matches of every agent under the agents' names: an agent
  whose name matches keeps all its models, otherwise only its matching models stay ("No
  models match." when none do). Typed keys stay in the field; ↓ moves to the first row
  left, Enter picks it, ↑, Tab and Escape reach the menu as usual.
- **Columns** (`PickerColumns`, one element, side by side, 4 apart, 284 tall: a 28 title
  and eight 32 rows; they give way in a short window):
  - **Rail** (32 wide, the group "Agents"): one 32 square per agent with its 16 px mark,
    named for screen readers and on hover. The selected fill marks whose models show; the
    thread's own agent has the brighter mark (`ink`, the others `ink-3`). Picking a mark
    only shows that agent's models: the thread changes when one of them is picked. It
    starts on the thread's agent each time the popover opens.
  - **Models** (312 wide, the group "Agent and model", the only part that scrolls): a 28
    tall line with the agent's name in `text-label` `ink-3` and, at its end, its setup on
    this device, which stays on top while the models scroll; then the models as radio items
    (32 tall). The picked one has the selected fill, medium text and the check, and is
    scrolled into view as the popover opens. A model that ran on this device before shows,
    at the end of its row, the meter and level it was last on, in `text-label` `ink-3`.
    Picking another agent's model switches agent and takes this device's last picks for
    it. An agent that offers no model is one row with its name and why ("Signed out", "Not
    installed", "Needs an update", "Not ready"); a managed one that only lacks its sign-in
    has "Sign in" beside it, a menu item drawn as the small outline button.
  - **Effort** (152 wide): the title "Effort" with the picked model's name at its end, then
    exactly the levels the agent's program lists for that model, each with the meter; the
    picked one as in the model column. The level the program itself starts the model on
    says "Default" at its end, when the program tells (Codex does). A model with no levels
    says "This model has no effort levels."; an agent none of whose models has any shows no
    column.
- **Setup** (`SetupMenu`, on every agent that supports managed clients): the quiet word
  "Managed" or "My own setup" with ⇅ (24 tall, radius 8) opens a 256 wide menu card under
  it: "Managed by Tokamaq" and "My own setup" as radio items, one quiet line that switching
  starts a fresh CLI session, and "Sign out" for a signed-in managed agent. Picking one
  closes the card.
- **Sign-in** (`SignInPanel`): a tray box (`bg-tray`, radius 8) between the columns and the
  bar, there only while a managed sign-in is under way (`signInManaged`, polling
  `managedSignInStatus`): the address and code to enter, the field to paste an
  authorization code into, or the terminal command to copy. While a first managed download
  is still running and no command exists yet, it says "Preparing &lt;agent&gt;. The first
  download may take a few minutes; sign-in will open if needed." It takes the columns'
  width, never its own. On Send, `ai` awaits `prepareManaged` (when offered) before
  starting the 60-second turn start-up clock so a first download does not trip the
  start-up timeout.
- **Bar** under the columns (40 tall, tray tone, radius 8, gap 4): Speed when the agent
  offers it and the access level, then on the right this computer's mark and name in
  `ink-3`, cut short when long. Each setting (`Setting`) is its value with its icon and ⇅
  in `text-label` medium (32 tall, the menu item's look) and opens its options as radio
  items in a menu card above it; picking one closes the card and leaves the popover open.
  An agent's ordinary speed ("default") reads "Standard". Left out while the agent cannot
  answer.
- **No mode.** The picker offers no Build or Plan. A turn runs in the agent's ordinary mode
  (the first it lists); a mode a thread stored earlier is not shown, stored again or sent.
  Agents still report `modes`.
- **Keys**: ↑ and ↓ run through the rail, the models, the levels and the bar in that
  order. Enter, Space or → on a setting or a setup opens its options with focus inside;
  Escape or ← closes them and returns to it. Escape on the popover closes it.
- A model or a level is a menu radio item, so the popover stays open while several
  change; each pick is stored at once (`choices:set`, or the new thread's window state).

**A level belongs to its model.** The thread stores one level, its model's. This device
also keeps the level each model was last on (`lastEfforts` in `lib/choices.ts`, by agent
and model). Picking a model brings its own level back; the model left keeps the one it had.
So Opus on High and Haiku on Low stay so while switching between them, in every thread and
after the picker or the app is opened again. A model that never ran here takes the level
in use when it offers that one, otherwise its default: the one its program names
(`defaultEffort`), else its first. The turn is sent with exactly what the row shows, and
each agent passes it to its program as that program takes it.

The caller action `agents:list` takes an optional `threadId` for an open
thread, or `draft: true` for the new-thread composer. The picker refreshes its
scoped options when it opens or an addition calls `refreshCatalog`. Calls
without either scope still feed discovery, reply marks, and the thread list.
A scoped exclusion leaves the current agent selected, labels it "Not
available", and holds Send. A plugin that is gone still says it isn't installed.
A turn that needs a newer app to run its hooks asks the person to "Update
Tokamaq on this computer to send turns." If the app closes during a turn,
the interrupted reply shows "Interrupted · Tokamaq was closed".

An out-of-date model or speed falls back to the first offered one and an out-of-date
level to its model's default (`shared/offered.ts`). With launch settings the CLI validates the choices;
AI does not use the ordinary personal catalog for the launch probe.

A launch hook can supply environment variables and CLI arguments. List credential
variable names in `secretEnv` to redact their values from reports. Provider keys
are redacted automatically. Redaction uses credential values of at least 16
characters. A hook can also
supply one OpenAI-compatible Responses provider as `provider: { baseUrl, keyEnv,
key }`. Codex builds the provider arguments and keeps the key out of command
environments. If two plugins set the same variable or both set a provider, the
error names both plugins. If a hook tries to replace a flag or config key
Tokamaq owns, the reply names the plugin and the setting. These checks run
before the agent CLI starts.

Launched turns use the project's settings and a private CLI home on the
Runner. A thread resumes its previous agent session only when the same
plugins contributed launch settings with the same stable identities; changing a
per-turn key does not change the home. The launch request supplies an agent id,
a fresh launch id, and the requested model when one was chosen. Calling
`point(ctx, "ended", { launchId })` in a finalizer gives additions the same
launch id on completion, setup failure, or stop without exposing credentials.
Deleting the thread from the Runner removes its local homes. The same setup
messages cover missing or outdated CLIs, and turn errors hide launch credentials.
An older desktop or Runner that cannot run turn hooks gets an update message
in the thread. These states use the existing error surfaces and are not drawn on
the Paper page.

## Parts it offers

The compiler generates a typed `find` function in `plugin:ai/client` for its JSX elements,
including the picker and the agent row. See
`plugins/ai/src/client/_generated/components.d.ts` for the generated search types.
Agent plugins supply data through `plugin:ai/contracts`.

The picker publishes `ai.find("chipExtras")` for closed-chip
content and `ai.find("extraColumns")` for extra radio columns. The
composer exposes `ai.find("statusExtras")` for extra notices; the working thread
detail exposes `ai.find("detailExtras")` beside its model. AI Profiles
fills these parts when installed.

## What it adds to others

All actions are in `plugins/ai/src/client/api.ts`.

| Target (chat part)        | Action                               | What is drawn                                                                                                                            | File                                      | Paper artboard                                                                |
| ------------------------- | ------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------- | ----------------------------------------------------------------------------- |
| `chat.find("box")`        | after                                | Agent row: the agent picker's chip (mark, model · effort, ⇅) and the access level; a line on the right ("esc to stop" in the running window; "Messages wait for Ari's turn" for another member who can run here). Its popover opens above the tray      | `ui/agent-row.tsx`, `ui/agent-picker.tsx` | every `AI ·` artboard; open in `AI · picker open`                             |
| `chat.find("top")`        | prepend, while a question waits      | Permission card: lock, "Fake agent wants to run", the command in mono, Approve / Always allow this session / Decline / Cancel (keys 1–4) | `ui/permission-card.tsx`                  | `AI · permission question`                                                    |
| `chat.find("SendButton")` | layer, while the thread's turn runs | Stop for anyone who sees the thread. Stop and send appears before it with a runnable draft; Stop escalates automatically after 3 s. If the turn is still active after 10 s, the running window offers Force stop as a fallback.                                                                                                        | `ui/turn-controls.tsx`                    | `AI · reply running`, `AI · permission question`                              |
| `chat.find("body")`       | after, author's queued message        | Quiet Edit and Cancel buttons under the body                                                                                             | `ui/queued-message.tsx`                  | not drawn yet                                                                 |
| `chat.find("body")`       | layer, while the author edits         | Queued label, inline text editor, Save and Discard inside chat's queued body                                                             | `ui/queued-message.tsx`                  | not drawn yet                                                                 |
| `chat.find("heading")`    | layer                                | "What should Fake agent work on?" (the agent's name); otherwise chat draws its own heading                                               | `api.tsx` (keeps chat’s heading)          | `AI · new thread`                                                             |
| `chat.find("header")`     | layer, agent replies                 | Agent mark and the model ("work" for the test agent), no time                                                                            | `ui/reply-header.tsx`                     | `AI · reply running`, `reply finished`, `reply opened`, `permission question` |
| `chat.find("footer")`     | prepend, agent replies                | Thinking (quiet, folded), the actions line (folded, 32 px on the hover tone, at least 360 wide), one row per helper agent                | `ui/reply-work.tsx`                       | `AI · reply running`, `reply finished`; opened in `AI · reply opened`         |
| `chat.find("body")`       | after, agent replies                 | Tasks card, plan card, usage line (left out when the agent counted 0 in and 0 out)                                                       | `ui/reply-cards.tsx`                      | `AI · reply running` (tasks), `reply finished`, `reply opened`                |
| `chat.find("body")`       | layer, running agent reply            | Live Markdown in the same position as the final Chat message; steered replies share this source. | `ui/reply-text.tsx` | `AI · reply running` |
| `chat.find("body")`       | layer, agent replies with steers     | Signed follow-ups and Markdown replies, in order                 | `ui/turn-steers.tsx`                      | `AI · reply steered`                                                          |
| `chat.find("status")`     | prepend                              | Status icon: running, needs you (amber lock), done, failed                                                                               | `ui/thread-status.tsx`                    | `AI · reply running`, `reply finished`, `reply opened`, `permission question` |
| `chat.find("detail")`     | append, while running or waiting     | Agent mark, model in mono, folder                                                                                                        | `ui/thread-status.tsx`                    | `AI · reply running`, `AI · permission question`                              |
| `chat.find("detail")`     | after, while helpers run             | Half rows, one per helper agent                                                                                                          | `ui/thread-status.tsx`                    | `AI · reply running`                                                          |
| `chat.find("agent-mark")` | append | The agent's mark in another plugin's list (Code's thread card) | `ui/agent-mark.tsx` | `Code · sidebar, needs you` (page `App 1:1 · Code plugin`) |

A steer continues the same execution. Before delivery, the Runner publishes its latest
output and the server closes the preceding assistant message. The reply reads these
exchanges separately from the thread list. Each assistant message has a model header
and Markdown; each follow-up is signed by the sender and marked “Sending…” until
the provider handler accepts it. This is not a read receipt. A refused handoff
leaves the draft in the composer. Older replies still use their original offsets.

The live work appears once, after the latest text and cards, before the change card, and
settles there when the turn ends. Work from before a steer stays above that steer. See [App 1:1 · Code & Chat components](https://app.paper.design/file/01M71V1GDSWDYPVJ0VPPF6TVNZ/Pa1K) for the Steer component and multi-repo capture.
Replies without steers keep chat's own body.

It also turns chat's Send off with `holdSend` while the thread's agent is
unavailable, and listens to `onSent` / `onDraftSubmit`. The same status line
distinguishes a missing CLI from “Codex couldn't run. Check the installation
and its permissions.” (also for Claude), an update, sign-out, and “Codex is
slow to start. Try again.” A CLI that exits during setup shows the first
usable line of its error and the next step. A turn is stoppable while its
CLI is being checked, before a prompt is sent. Startup has one 60-second
budget across discovery and opening the CLI. First use waits inside that
budget in the existing starting state. A known account's sign-in and model
choices can be reused for 24 hours while discovery refreshes in the
background. The picker and turns share discovery for each agent and CLI
home. Opening the picker requests a fresh check and keeps showing its last
answer while waiting. A definite sign-out, missing CLI, or CLI that cannot
run replaces that answer and holds Send without switching the selected agent.
A known credential change invalidates the remembered choices. A failed
background refresh does not end a running turn. Startup diagnostics
are for the selected agent and contain the step, elapsed milliseconds, and
the program path with the home prefix and email components obscured.

## If you change X, check Y

- Steered replies use Chat’s Markdown. Check both Code themes on the
  inline snippets and fences in `AI · steered Markdown reply` when
  changing how a reply is divided into parts.

- `threads:statuses` (state, activity, start time, the sender's question): Chat's
  list and Code's sidebar both read it; Code words the activities in
  `plugins/code/src/client/lib/agent-status.ts`.
- The agent row's height (`h-8`) or its 4 px start padding: chat's
  composer tray (gap 4, 4 px edge) must still frame it; the first icon aligns
  with the message text and draft images 16 px inside the box.
- `PickerChip` (the ghost `Menu.Trigger`): Button's `md` size owns its height,
  padding and text; changing Button's ghost look changes the chip.
- The popover's anchor is the agent row's parent, chat's composer tray: if chat
  moves `chat.find("box")`'s siblings out of the tray, the popover moves with them.
- Picker extras, catalog scope, Send warnings and thread detail: check the
  [AI Profiles](../ai-profiles/DESIGN.md) additions. Reply and thread marks still use
  unscoped discovery; Chat's `detail` part holds the working and idle details.
- The picker's items are `Menu.RadioItem`s and its card is `Menu.Content`: their
  look (32 rows, the check, padding 4, radius 12) is `@tokamaq/ui`'s menu.
- The picker's sizes are in `src/client/styles.css`: the rail (32), `--container-models`
  312 and `--container-effort` 152 set the popover's width, `--spacing-list` 284 the
  columns' height, `--container-setup` 256 a setup card. The bar and the sign-in box take
  the columns' width (`w-0 min-w-full`), so neither can widen the popover.
- A title is `h-title` (`--spacing-title`, 28): the theme's scale has no `h-7`, which
  draws nothing. [AI Profiles](../ai-profiles/DESIGN.md) defines the same token for its
  "Profile" title, so change both together.
- An extra column is a sibling of the rail, the models and "Effort" and must not scroll
  them: it gets the columns' height. Check `AI · picker open` and AI Profiles' picker
  artboards when changing the picker's layout.
- The options behind a setting or a setup are `@ui-sdk/solid/menu`'s `MenuSub` parts with
  `Menu.popupClass` and `Menu.itemClass`: `@tokamaq/ui`'s menu has no submenu of its own.
  Their open state, like the rail's, is a `transient` signal: the plugin build keeps a
  component's own signals across mounts, which would reopen them with the picker.
- The Stop and send button shares the chat composer's Send row. Keep
  room for its draft action beside Stop and keep the agent row's status line clear.
- The queued editor keeps chat's body and dashed outline. Check chat's
  message gap and queued body when changing the editor or its actions.
- The permission card padding (`py-1 ps-3 pe-1`): chat's `chat.find("top")`
  gap and the box below it.
- The reply header (`h-5`, mark 14 px, model in `text-data`): chat's
  `chat.find("header")` height; the user's header uses the same 20 px line.
- Work lines and cards (`max-w-read` 560, `min-w-fold` 360): chat's message
  column (760) and `code`'s change card, which spans the full column.
- The steered body (`ui/turn-steers.tsx`) shares Chat's Markdown and thread
  width. On `AI · steered Markdown reply`, prose, literal steers, tables and
  code all run the 760 px column. Tables and code scroll within their own
  surfaces. Check selection while the last block streams and Copy when
  the fence closes. Keep its author line (18 px avatar, `text-label text-ink-3`, `h-5`)
  aligned with Chat. Messages sit 40 px apart (`gap-10`); each header sits
  8 px above its text. A user's steer keeps literal whitespace and punctuation,
  in Chat's `.tokamaq-prose` reading style.
- `ReplyCards` relies on chat's `Message` gap (8) plus its own `pt-2` for the
  16 px between text and card; changing either changes the other.
- Status icon size (16) and the detail line: chat's `ThreadRow` lead lane
  (`w-4`) and its double-row height.
- `AgentMark` (paths only, painted in currentColor): the marks `claude` and
  `codex` ship must stay single-colour paths.

The permission card draws inside `top` and uses its containing composer tray
to check which prompt has focus for the digit shortcuts. The composer's
public props have no focus or DOM handle, so an attachment alone cannot
replace that check.

## Primitives used

`Avatar` (steers), `Button`, `buttonVariants` (the picker's "Sign in"), `cn`, `Collapsible` (Thinking uses its `quiet` trigger), `Icon`, `icons`, `Kbd`, `Menu` (the picker: `Trigger`, `Content`, `RadioGroup`, `RadioItem`, `Item`, `Separator`, `popupClass`, `itemClass`, with `@ui-sdk/solid/menu`'s `MenuSub`, `MenuSubTrigger`, `MenuSubContent`, `MenuRadioItem` and `MenuItem`), `rowVariants`,
`StatusIcon`, `Textarea` (queued editor), `Tooltip`; its own `AgentMark` and `Spinning`.

## Open questions

- The owner's "2 · Proposed" drawing lists every agent's models in one column, with Speed
  as segments. The picker now shows one agent at a time behind a rail, after the owner's
  later note, and Speed as a value that opens its options (`@tokamaq/ui` has no segmented
  control). The drawing has not been redrawn to match; `AI · picker open` has.
- The picked row and the row under the pointer or the keys share one tone on a card
  (`bg-selected` and `bg-hover` are both `band` there); the check and medium text tell the
  picked one apart.
- A setting's options are 192 wide at least (the menu's `min-w-menu`), wider than "Full
  access / Ask first" needs.
- Claude's program names no default level, so a Claude model that never ran here and
  cannot take the level in use starts on its first, "Low".
- The per-thread scope argument on `agents:list` is pending owner confirmation.
  Picker choices on launched turns are still validated by the CLI.
- The closed chip shows the model and effort only; the speed is read in the popover.
- The agent rows on every `AI ·` artboard were taken from `feature/tkm-259` (TKM-259); the
  rest of those artboards is still the earlier copy. The popover on `AI · picker open` was
  redrawn by hand from the picker's own sizes and tones, with the three real agents, not
  captured from a running app. The other artboards' agent rows still show the mode beside
  the access level.
- The Paper copy uses the test agent ("Fake agent", models named after
  replays such as "work"). Real agents show their own names and models.
