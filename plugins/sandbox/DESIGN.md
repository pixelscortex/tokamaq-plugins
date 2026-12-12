# Sandbox

## Screens

**Thread sandbox popover** (`src/client/thread-sandbox.tsx`): in Chat, a compact
trigger sits in `Region.Footer` on the left, beside the Thread MCP trigger and
with its exact geometry (24 px high, 12 px mark, 8 px radius). The trigger shows
the sandbox mark alone on an idle thread; while a job is queued, running or
being cancelled it adds the one status word ("Queued", "Running", "Stopping"),
and a finished job leaves a 6 px dot on the mark — green completed, red
failed, nothing for cancelled — until the next run. Clicking opens a stage-clamped, at most 368 px
popover anchored above the trigger (`surface-card`, `border-edge` ring,
`shadow-float`, radius 12):

- Header (40, `border-edge-soft` rule): the mark, **Sandbox**, and the current
  job's status word in `text-data text-ink-3`; a ghost **Back** appears on the
  right while composing a new run over a finished one.
- Compose (no job yet, or after **New run**): the "Run on" label and one 32 px
  row per provider. The picked row has a check and quiet fill; unavailable
  rows show Offline. The first available provider is picked by default.
  Both request and result scroll at 176px. The footer reads
  "Uses this thread’s profile and text history. Local files stay on this device." on the left and the primary **Send** (sm) on the right, off until an
  online provider is picked and the request is nonempty and within the
  server's 16,000-character bound (mirrored in `src/client/lib/model.ts`).
- Active job: the running StatusIcon and "Waiting for Daytona" /
  "Running on Daytona" / "Stopping the run", with a ghost **Cancel** on the
  right, disabled while cancelling.
- Finished job: the done or failed StatusIcon (the muted mark for a cancelled
  run) and "Completed on Daytona" / "Failed on Daytona" / "Cancelled"; the
  returned message in a `surface-tray` scroll area capped at 176 px; **New
  run** on the right opens the compose form again.
- A refused Send (not the thread's creator, a turn still running, the provider
  offline, an over-long request) shows the server's sentence as a red label
  line above the hint; the typed request stays.
- With no provider registered yet, the compose form is one line: "No sandbox
  workers are connected. A worker registers itself with the workspace server;
  its key stays in the server's environment."

Escape and clicking outside close the popover. Switching threads closes it and
drops the draft.

Configuration never enters the window: providers come from the server's
`sandbox:providers` query (a worker that has called in with the key held in
the server's `TOKAMAQ_SANDBOX_WORKER_KEY`), and the popover sends only the
thread id, the provider id and the request text. The run uses the agent, model
and effort of the thread's last turn, so the composer's agent row stays the
single place those are picked; the popover only names the destination.

Paper: [App 1:1 · Sandbox plugin](https://app.paper.design/file/01M71V1GDSWDYPVJ0VPPF6TVNZ/Pb14)
shows the trigger and each popover state.

## Parts it offers

None.

## What it adds to others

Chat: the footer trigger and popover on the open thread stage (after chat's
`ScrollArea`, like Thread MCP). The optional Code plugin gets the same control in CodeThreadStage.

## If you change X, check Y

- The trigger copies the Thread MCP trigger's geometry: a change to either
  footer trigger checks the other in [MCP](../mcp/DESIGN.md), or the footer
  row looks ragged.
- Status words and tones live in `src/client/lib/model.ts` and mirror the
  server's job statuses (`queued`, `running`, `cancelling`, `completed`,
  `failed`, `cancelled`): a new server status needs a word and a tone there.
- Changes to chat's footer region or thread stage: check the trigger still
  sits on the left, after MCP's, in both themes.

## Primitives used

Button, Icon, ScrollArea, StatusIcon and Textarea.
