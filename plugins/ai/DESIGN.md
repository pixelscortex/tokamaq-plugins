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

Anyone who can see the thread can stop its active turn, even without a folder.
The first Stop records who asked; the Runner checks for it while the turn runs.
Delegated tasks appear with the parent reply’s work. Each dense Row shows the
child agent and state, and usage when reported. The whole row opens the child
thread once it exists. An unfinished child stops when its parent turn ends.
After all before hooks succeed, optional turn hook notes add context to the
agent's prompt without changing the chat message.

All three delegation tools must be enabled for the running turn’s MCP session.
The window cannot call these actions directly. The SDK does not identify the
calling plugin, so another installed plugin acting for the member in that thread
can call the actions when the turn has an enabled session. Installed plugins are
trusted code the person chose to install.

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
agents on this machine. Each row shows the provider mark, setup, CLI version
and account state. Check for updates asks each managed provider for its stable
release. Install and Update apply only to the selected managed copy. Each download
locks its own row and shows Installing… or Updating…; other agents can download
at the same time. Check for updates waits until the downloads finish. A personal
CLI is never updated here. Windows has personal setups only. The setup switch
and sign-in controls share the picker's state.

The other screens are chat screens with ai's parts in them. The client draws them
when the caller has a Runner. Caller actions discover agents, run turns and handle controls.
The agent row says “Checking agents…” while the thread’s profile can still change
which agents are available. Send waits for the scoped catalog. A turn start with no Runner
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
| Reply while the turn runs: work line with the step and clock, Stop, thread status              | `ui/reply-work.tsx`, `ui/turn-controls.tsx`, `ui/thread-status.tsx` | `AI · reply running`        |
| Reply after the turn: reply header, "Worked · 5 actions", helper row, text, tasks, plan, usage | `ui/reply-header.tsx`, `ui/reply-work.tsx`, `ui/reply-cards.tsx`    | `AI · reply finished`       |
| Parent reply with delegated tasks: one helper row per task, opening its child thread | `ui/reply-work.tsx` | `AI · delegated tasks` |
| Thinking and the actions line opened                                                           | `ui/reply-work.tsx`                                                 | `AI · reply opened`         |
| Reply with steers: each follow-up drawn where it arrived in the text, as the person's message  | `ui/turn-steers.tsx`, `lib/steers.ts`                               | `AI · reply steered`        |
| Permission question on the composer (Ask first)                                                | `ui/permission-card.tsx`                                            | `AI · permission question`  |
| Another member's turn runs: "Messages wait for Sam's turn" in the agent row, Stop in this window | `ui/agent-row.tsx`, `ui/turn-controls.tsx` | `AI · waiting for another member` |
| Stop and send beside Stop, with a draft in the composer | `ui/turn-controls.tsx` | `AI · stop and send` |
| A queued message with Edit and Cancel | `ui/queued-message.tsx` | `AI · queued message` |
| The queued message's inline editor (Save, Discard) | `ui/queued-message.tsx` | `AI · queued message, editing` |
| Stop pressed in another member's window: "Stopping…" in the row and on the button | `ui/agent-row.tsx`, `ui/turn-controls.tsx` | `AI · stopping from another window` |
| The stopped reply ending "Stopped · by Ari"; a cancelled queued message keeps "Stopped" | chat's `ui/message.tsx` (the ending line), with the reason ai stores | `AI · stopped by another member` |

Not drawn yet: the thread list after several turns (its status icons show on the other artboards), the agent row's lines ("Codex isn't installed.", signed out,
"Only Sam can run the agent here", drawn on `App 1:1 · Code sync plugin` as
`Code sync · no code`), the picker over an open thread or with a second agent, a
pending steer, the expired question line, and "Force stop". The two-member
artboards come from `tests/e2e/browser/code-sync.spec.ts` ("two members'
turn states, for Paper"), with code and code-sync on.

### The agent picker

The agent row holds one picker, drawn by the owner in the Paper file "Tokamaq — Directions"
(artboard "6 · Thread · picker open"; the extra column is supplied by [AI Profiles](../ai-profiles/DESIGN.md)),
restyled by the page "Flow · Contrast + agent picker (proposal)" (artboard "2 · Proposed";
icons on "3 · Tokens", Picker icons).

- **Closed chip** (`PickerChip`): the agent's mark, the model, the effort meter and its
  level ("Opus 5.5 ▂▄▆ High"), then ⇅; no dots between them. It is the standard ghost
  `Menu.Trigger` (32 tall, fills while open). A missing or signed-out agent shows only its
  name; the row's line says why. Screen readers read "Agent: Claude · Opus 5.5 · High".
- **At a glance** (`Glance` in `agent-row.tsx`): after the chip, the thread's mode (when
  the agent offers one) and access level as quiet `text-ink-2` words with their icons in
  `ink-3`, 32 tall, `px-2`. They only show; the picker changes them. Left out while the
  agent cannot answer.
- **Icons** (`ui/picker-icons.tsx`, 14 px, text colour): Effort is four rising bars, a
  level filling its share (four levels fill one to four), empty bars at 20%; Mode is a
  hammer for Build and a checklist for Plan (no icon for another mode); Access is an open
  lock for Full access and a closed one for Ask first.
- **Popover**: opens 8 px above the composer tray, aligned to its start (the anchor is the
  agent row's parent). It is the standard `Menu.Content` card (padding 4, radius 12).
- **Search** (`PickerSearch`, top of the card): a borderless field, 32 tall, a 14 px search
  mark and "Search models" in `ink-3`, then a 1 px `edge` hairline. Focus moves to it as the
  popover opens. It filters the agent and model column: an agent whose name matches keeps
  all its models, otherwise only its matching models stay ("No models match." when none do).
  Typed keys stay in the field; ↓ moves to the first row left, Enter picks it, ↑, Tab and
  Escape reach the menu as usual.
- **Columns** (`PickerColumns`, one element, side by side, 4 apart), with no column title
  over the agents (the group keeps the name "Agent and model" for screen readers):
  - Agents and models (at least 344 wide): each agent's mark and name (`text-label`,
    medium, `ink-2`) as a 28 tall title, with how it is set up on this device ("Managed" or
    "My own setup") quiet on the right, then its models as radio items (32 tall), indented
    past the mark. Picking another agent's model switches agent and takes this device's last
    picks for it. An agent that offers no model (signed out, not installed) is one item with
    its name and setup word.
  - "Effort" (152 wide): the picked model's levels, each with the effort meter; the picked
    one in medium `ink`. Left out when the model has none.
- **Setup tray** (`ClientSection`, when the selected agent supports managed clients): a tray
  box (`bg-tray`, radius 8) with a radio choice between "Managed by Tokamaq" and "My own
  setup" for this agent on this device, and one quiet line noting that switching starts a
  fresh CLI session. Shown even while the agent is signed out so the person can switch or
  sign in. When managed is on and the agent is installed but signed out, a Sign-in row sits
  under it with the next step and a "Sign in" button (`signInManaged`, polling
  `managedSignInStatus` for Codex's device address and code, with a copyable terminal command
  fallback; while a first managed download is still running and no command exists yet, it says
  "Preparing &lt;agent&gt;. The first download may take a few minutes; sign-in will open if needed.").
  On Send, `ai` awaits `prepareManaged` (when offered) before starting the 60-second turn
  start-up clock so a first download does not trip the start-up timeout.
- **Bar** under the columns (40 tall, tray tone, radius 8, gap 12): Speed and Mode when the
  agent offers them, the access level (Full access, Ask first), and on the right this
  computer's mark and name in `ink-3`. Each is a row of radio items in `text-label` medium,
  `ink-2` with the picked one in `ink`; Mode and Access carry their icons. Left out while
  the agent cannot answer.
- Every option is a menu radio item, so the popover stays open while several change; each
  pick is stored at once (`choices:set`, or the new thread's window state) as before.
- A long model list scrolls inside the columns; the bar stays in view.

The caller action `agents:list` takes an optional `threadId` for an open
thread, or `draft: true` for the new-thread composer. The picker refreshes its
scoped options when it opens or an addition calls `refreshCatalog`. Calls
without either scope still feed discovery, reply marks, and the thread list.
A scoped exclusion leaves the current agent selected, labels it "Not
available", and holds Send. A plugin that is gone still says it isn't installed.
A turn that needs a newer app to run its hooks asks the person to "Update
Tokamaq on this computer to send turns." If the app closes during a turn,
the interrupted reply shows "Interrupted · Tokamaq was closed".

An out-of-date model, level, speed or mode falls back to the first offered one
(`shared/offered.ts`). With launch settings the CLI validates the choices;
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
| `chat.find("box")`        | after                                | Agent row: the agent picker's chip (mark, model · effort, ⇅); a line on the right ("esc to stop" in the running window; "Messages wait for Ari's turn" for another member who can run here). Its popover opens above the tray      | `ui/agent-row.tsx`, `ui/agent-picker.tsx` | every `AI ·` artboard; open in `AI · picker open`                             |
| `chat.find("top")`        | prepend, while a question waits      | Permission card: lock, "Fake agent wants to run", the command in mono, Approve / Always allow this session / Decline / Cancel (keys 1–4) | `ui/permission-card.tsx`                  | `AI · permission question`                                                    |
| `chat.find("SendButton")` | layer, while the thread's turn runs | Stop for anyone who sees the thread. Stop and send appears before it with a runnable draft; Stop escalates automatically after 3 s. If the turn is still active after 10 s, the running window offers Force stop as a fallback.                                                                                                        | `ui/turn-controls.tsx`                    | `AI · reply running`, `AI · permission question`                              |
| `chat.find("body")`       | after, author's queued message        | Quiet Edit and Cancel buttons under the body                                                                                             | `ui/queued-message.tsx`                  | not drawn yet                                                                 |
| `chat.find("body")`       | layer, while the author edits         | Queued label, inline text editor, Save and Discard inside chat's queued body                                                             | `ui/queued-message.tsx`                  | not drawn yet                                                                 |
| `chat.find("heading")`    | layer                                | "What should Fake agent work on?" (the agent's name); otherwise chat draws its own heading                                               | `api.tsx` (keeps chat’s heading)          | `AI · new thread`                                                             |
| `chat.find("header")`     | layer, agent replies                 | Agent mark and the model ("work" for the test agent), no time                                                                            | `ui/reply-header.tsx`                     | `AI · reply running`, `reply finished`, `reply opened`, `permission question` |
| `chat.find("body")`       | before, agent replies                | Thinking (quiet, folded), the actions line (folded, 32 px on the hover tone, at least 360 wide), one row per helper agent                | `ui/reply-work.tsx`                       | `AI · reply running`, `reply finished`; opened in `AI · reply opened`         |
| `chat.find("body")`       | after, agent replies                 | Tasks card, plan card, usage line (left out when the agent counted 0 in and 0 out)                                                       | `ui/reply-cards.tsx`                      | `AI · reply running` (tasks), `reply finished`, `reply opened`                |
| `chat.find("body")`       | layer, agent replies with steers     | The text cut where each steer arrived; between the parts "↳ Steer" (quiet label), then the person's author line and text                 | `ui/turn-steers.tsx`                      | `AI · reply steered`                                                          |
| `chat.find("status")`     | prepend                              | Status icon: running, needs you (amber lock), done, failed                                                                               | `ui/thread-status.tsx`                    | `AI · reply running`, `reply finished`, `reply opened`, `permission question` |
| `chat.find("detail")`     | append, while running or waiting     | Agent mark, model in mono, folder                                                                                                        | `ui/thread-status.tsx`                    | `AI · reply running`, `AI · permission question`                              |
| `chat.find("detail")`     | after, while helpers run             | Half rows, one per helper agent                                                                                                          | `ui/thread-status.tsx`                    | `AI · reply running`                                                          |

Where a steer goes: when it is recorded, the server keeps the length of the
reply's stored text (`turns.steerOffsets`, parallel to `steers`). The reply
splits its text there, trims the blank line around the split, and never
splits inside a code fence (a steer sent inside one moves after the fence's
closing line). A steer still on its way to the agent shows at the end of the
text so far. Turns stored before offsets draw their steers after the text,
in the same look. Replies without steers keep chat's own body.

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

- The agent row's height (`h-8`) or its missing start padding: chat's
  composer tray (gap 4, 4 px edge) must still frame it; the chip's edge sits
  on the box edge above it.
- `PickerChip` (the ghost `Menu.Trigger`): Button's `md` size owns its height,
  padding and text; changing Button's ghost look changes the chip.
- The popover's anchor is the agent row's parent, chat's composer tray: if chat
  moves `chat.find("box")`'s siblings out of the tray, the popover moves with them.
- Picker extras, catalog scope, Send warnings and thread detail: check the
  [AI Profiles](../ai-profiles/DESIGN.md) additions. Reply and thread marks still use
  unscoped discovery; Chat's `detail` part holds the working and idle details.
- The picker's items are `Menu.RadioItem`s and its card is `Menu.Content`: their
  look (32 rows, the check, padding 4, radius 12) is `@tokamaq/ui`'s menu.
- The column widths (`--container-models` 344, `--container-effort` 152 in
  `src/client/styles.css`) set the popover's width; the bar can make it wider.
- The `managed` `Chip` (`size="sm"`) sits beside the agent's name in `AgentModels`;
  `ClientSection` sits between `PickerColumns` and `PickerSettings` and stays visible while
  the agent is signed out, with copyable sign-in commands constrained to `max-w-models` so
  they do not widen the popover. Check `AI · picker open` and [AI Profiles](../ai-profiles/DESIGN.md)
  when changing picker layout.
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
- The steered body (`ui/turn-steers.tsx`) repeats chat's body text style
  (`text-read`, `whitespace-pre-wrap`, `max-w-read`) and chat's author line
  (avatar 18, name in `text-label text-ink-3`, `h-5`); change those in chat
  and change them here. Its pieces sit 16 apart (`gap-4`), and a steer
  has `py-2` more on each side (24 between it and the agent's text).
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

`Avatar` (steers), `Button`, `Collapsible` (Thinking uses its `quiet` trigger), `Icon`, `icons`, `Kbd`, `Menu` (the picker: `Trigger`, `Content`, `RadioGroup`, `RadioItem`), `rowVariants`,
`StatusIcon`, `Textarea` (queued editor), `Tooltip`; its own `AgentMark` and `Spinning`.

## Open questions

- The owner's drawing shows Speed as segments on a darker track and Mode, access and
  "Runs on" as small dropdowns. `@tokamaq/ui` has no segmented control or submenu for a
  menu, and its menu items own their look, so the bar uses plain radio items side by side
  (the check marks the pick) and "Runs on" names the caller’s computer. Turn actions use caller placement.
- The drawing marks the picked row with a fill and medium text; the menu's radio item marks
  it with its check only.
- The popover is wider than drawn (about 686 against 512) because the bar's radio items
  are wider than the drawn dropdowns, and a long model list can reach the top of the window.
- The per-thread scope argument on `agents:list` is pending owner confirmation.
  Picker choices on launched turns are still validated by the CLI.
- The closed chip shows the model and effort only; speed, mode and the access level are
  read in the popover.
- The agent rows on every `AI ·` artboard and the whole `AI · picker open` artboard were
  taken again from `feature/tkm-259` (TKM-259); the rest of those artboards is still the
  earlier copy. The picker's computer shows "This Mac" in Paper, not the test computer's name.
- The Paper copy uses the test agent ("Fake agent", models named after
  replays such as "work"). Real agents show their own names and models.
