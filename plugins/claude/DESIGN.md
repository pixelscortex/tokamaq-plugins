# Claude

The Claude agent for `ai`. It draws no UI and publishes no parts. What a
person sees of it is data it gives `ai` through the `agent` contract, drawn
by ai's parts inside chat. Its `info` and `start` caller actions discover
and run the CLI on the sender's Runner.
No Paper page of its own: its data shows on `App 1:1 · AI plugin` (the
copy uses the test agent in its place).

## Screens

None.

## Parts it offers

None.

## What it adds to others

| Target                                    | What                                                                                           | File                                                                         | Paper artboard (test agent in its place)                                      |
| ----------------------------------------- | ---------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| ai agent row, reply header, thread detail | Name "Claude" and its mark (LobeHub's Claude icon, single-colour paths)                        | `plugins/claude/src/server/agent.ts`, `src/server/icons/claude.svg`          | every `AI ·` artboard                                                         |
| ai Model picker                           | Claude's models by the names people know (no alias labels)   | `src/server/agent.ts`                                                        | the model ("work") on every `AI ·` agent row; menu not drawn yet              |
| ai Level picker                           | Each model's effort levels, as Claude reports them                                             | `src/server/agent.ts`                                                        | not drawn yet (the test agent has no levels)                                  |
| ai Speed picker                           | Standard and Fast, only when Claude reports fast mode                                          | `src/server/agent.ts`                                                        | not drawn yet (the test agent has no speeds)                                  |
| ai agent row line                         | "Claude isn't installed." / "Claude is signed out. Sign in, then come back." / the update line | `src/server/agent.ts` (info), lines in `plugins/ai/src/client/lib/agents.ts` | not drawn yet                                                                 |
| ai reply                                  | Thinking summaries, tool steps, tasks, usage; permission questions on Ask first                | `src/server/events.ts`, `src/server/permissions.ts`                          | `AI · reply running`, `reply finished`, `reply opened`, `permission question` |

Startup timeouts say “Claude is taking long to start. Try again.” A program
that exits during setup reports its first usable error line. A signed-in
account keeps its last good model list after a slow or empty refresh; without
one the row says “Could not load Claude models. Try again.” See the
[AI plugin's status line](../ai/DESIGN.md).

Before the prompt is sent, Stop kills the CLI and the reply ends as stopped.
The AI row distinguishes a missing CLI, an unexecutable installation, a slow
startup, and an unavailable account catalog. Each failure gives a next step.

The picker and turn startup share the Claude sign-in probe and model list.
They can use the last successful answer for the known account for up to
24 hours while discovery refreshes. First use waits within the turn's
startup budget.

## Managed Claude

The device chooses between "Managed by Tokamaq" and "My own setup" in the
agent picker (or through the `setClient` plugin action). A person with no
remembered choice for Claude on this device gets managed; a person who already
used Claude on this device keeps their own setup until they switch. Delegated
children use the same device choice. Profile turns keep their existing launch
path (and Anthropic key check); managed turns do not require an API key. "My own
setup" still uses the person's installed `claude`.

Managed Claude fetches its own pinned copy of the Claude Code CLI from
Anthropic's release host (`downloads.claude.ai`) and never falls back to a
`claude` on `PATH`. The standalone executable is kept at
`<app data>/managed/bin/claude/<version>/claude`, shared by all members on the
device. When that file is missing, general agent discovery returns a selectable
Claude row immediately without downloading so other agents are not blocked; the
download starts when the person signs in to or targets managed Claude. The first
time managed Claude is prepared and that file is missing, Tokamaq downloads the
platform binary to a temporary file in that folder, verifies its pinned SHA-256
digest from Anthropic's release manifest, marks it executable, and renames it
into place; a wrong digest deletes the temporary file and fails with a retryable
error. Once the file is present, no network is used. If the file is missing and
there is no network, managed Claude fails with a retryable message. Managed
Claude sets `DISABLE_UPDATES=1` so the pinned copy does not self-update or write
into the person's own folders. To change the version, update the pinned table
(`PINNED_CLAUDE` in `src/server/managed.ts`) with the new version, release URL,
and SHA-256 digests; the next preparation fetches the new version into its own
versioned folder.

Each member still gets one persistent, owner-only folder on the Runner:
`<app data>/managed/id-<SHA-256 of member ID>/claude`, passed via
`CLAUDE_CONFIG_DIR`. The environment starts from the shared managed allowlist
(dropping all `ANTHROPIC_*`, `CLAUDE_*`, `AWS_*`, `OPENAI_*`, `TOKAMAQ_*`,
gateway, and token variables), sets `CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST=1` so
project settings files cannot override provider routing or auth, sets
`DISABLE_UPDATES=1`, and restores the Runner user's real `HOME` without managed
`XDG_*` overrides so shell commands keep working with `git` and `ssh`.

Managed launches pass `--setting-sources project`, `--no-chrome`,
`--strict-mcp-config`, and `--settings` with `disableAllHooks: true` and
`autoMemoryEnabled: false`. User settings, memory, hooks, plugins, skills, and
MCP servers are not loaded. Project `.mcp.json` is ignored; Tokamaq's MCP server
is the only MCP registration when MCP is present. Because `--setting-sources
project` is kept so Claude still reads the working folder's `CLAUDE.md`, project
`.claude/settings.json` (other than hooks and auto-memory) and project skills or
rules in `.claude/` are also read by Claude Code.

Sign-in runs Claude Code's own `claude auth login` in the managed folder
(`signInManaged`), or via the copyable `env -i` terminal command reported when
signed out. Tokamaq never reads or stores the OAuth token. A signed-out managed
Claude never falls back to the person's own setup, and the person's own Claude
stays signed in. Managed Claude is refused on Windows with the same message as
Codex (`Managed clients are not available on Windows yet.`).

Run `bun run test:live managed-claude --agent claude` to check a private Runner.
Default mode verifies managed Claude is signed out and the person's own Claude
stays signed in without starting login or sending a prompt. Add `--sign-in` to
start login and run one Haiku turn checking input tokens, `tokamaq`-only MCP,
and project `CLAUDE.md`.

## If you change X, check Y

- The icon file: ai keeps only the viewBox and path outlines and paints them
  in the text colour (`plugins/ai/src/client/ui/agent-mark.tsx`). Colours,
  gradients or non-path shapes in the SVG are dropped.
- Model names: ai trims a leading "Claude " from a model's name
  (`modelLabel`), so "Claude Opus 5.5" shows as "Opus 5.5".
- Offering a picker list (speeds, efforts) makes that picker appear in the
  agent row; an empty list hides it. The row's width changes with it.
- `client` on `Info` and the `setClient` / `prepareManaged` / `signInManaged` contract methods
  drive ai's picker setup row, `managed` tag, pre-clock download preparation, and Sign-in row (`plugins/ai/src/client/ui/agent-picker.tsx`, `plugins/ai/src/server/agents.ts`).

## Primitives used

None.

## Open questions

- Claude's free-text questions are not shown: they are outside the four
  answers ai's permission card offers (plugin README).
