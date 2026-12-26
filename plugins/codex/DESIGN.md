# Codex

The Codex agent for `ai`. It draws no UI and publishes no parts. What a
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

| Target                                    | What                                                                                             | File                                                                 | Paper artboard (test agent in its place)                                      |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| ai agent row, reply header, thread detail | Name "Codex" and its mark (LobeHub's OpenAI icon, single-colour paths)                           | `plugins/codex/src/server/agent.ts`, `src/server/icons/openai.svg`   | every `AI ·` artboard                                                         |
| ai Model and Level pickers                | The model catalog (default model first), each model's efforts and the level Codex starts it on (`defaultReasoningEffort`) | `src/server/models.ts`                                               | the model ("work") on every `AI ·` agent row; levels and menus not drawn yet  |
| ai Speed picker                           | Standard and the catalog's service tiers (`priority` is Fast), only when the catalog lists tiers | `src/server/info.ts`                                                 | not drawn yet (the test agent has no speeds)                                  |
| ai Mode picker                            | Default and Plan                                                                                 | `src/server/info.ts`                                                 | "Default" on every `AI ·` agent row; menu not drawn yet                       |
| ai agent row line                         | "Codex isn't installed." / signed out / update needed                                            | `src/server/info.ts`, lines in `plugins/ai/src/client/lib/agents.ts` | not drawn yet                                                                 |
| ai reply                                  | Tool steps, tasks, the proposed plan, helper agents, usage; approvals on Ask first               | `src/server/reports.ts`, `src/server/approvals.ts`                   | `AI · reply running`, `reply finished`, `reply opened`, `permission question` |

Startup timeouts say “Codex is taking long to start. Try again.” A program
that exits during setup reports its first usable error line. A signed-in
account keeps its last good model list after a slow or empty refresh; without
one the row says “Could not load Codex models. Try again.” See the
[AI plugin's status line](../ai/DESIGN.md).

Before the prompt is sent, Stop kills the CLI and the reply ends as stopped.
The AI row distinguishes a missing CLI, an unexecutable installation, a slow
startup, and an unavailable account catalog. Each failure gives a next step.

The picker and turn startup share account discovery. They can use the last
successful sign-in and model list for the known account while a fresh probe
runs. Without that answer, discovery uses the turn's remaining startup
budget. For a ChatGPT account, Codex may look up workspace routing over the
network even though the app requests no token refresh. A routing timeout
can be retried within that same startup budget.

## Managed Codex

The device chooses between "Managed by Tokamaq" and "My own setup" in the
agent picker (or through the `setClient` plugin action). A person with no
remembered choice for Codex on this device gets managed; a person who already
used Codex on this device keeps their own setup until they switch. Delegated
children use the same device choice. Profile turns keep their existing launch
path. "My own setup" still uses the person's installed `codex`.

Managed Codex fetches its own pinned copy of the Codex CLI from OpenAI's
GitHub releases (`openai/codex`) and never falls back to a `codex` on `PATH`.
The binary and its companion `codex-code-mode-host` are kept at
`<app data>/managed/bin/codex/<version>/`, shared by all members on the device.
On Windows, that folder holds `codex.exe`, the code mode host, the exec server,
and the command runner and sandbox setup helpers. When the CLI is missing, general agent discovery
returns a selectable Codex row immediately without downloading so other agents
are not blocked; the download starts when the person signs in to or targets
managed Codex. The first time managed Codex is prepared and
that file is missing, Tokamaq downloads the platform archive to a temporary
file in that folder, verifies its pinned SHA-256 digest, unpacks it with
`tar`, marks it executable, and renames it into place; a wrong digest deletes
the temporary file and fails with a retryable error. Once the file is present,
no network is used. If the file is missing and there is no network, managed
Codex fails with a retryable message. Managed Codex passes
`check_for_update_on_startup=false` so the pinned copy does not prompt for
updates. AI → Agents can also check the vendor release and install it explicitly.
A newer selected version takes precedence over the bundled default on this
device. The previous binary stays in its versioned folder.

Each member still gets one persistent, owner-only directory on the Runner:
`<app data>/managed/id-<SHA-256 of member ID>/codex`. On Windows, the Runner
verifies that its account alone has access to that folder. Version, account and
model discovery run there. A signed-out managed client stays signed out,
even while the personal client is signed in.

Codex stores the managed login in that directory using its file credential
store. The managed directory gets its own OS home and XDG directories. It
does not load the person's Codex settings, skills, hooks, plugins, shell
startup files or MCP registrations. Codex reads `AGENTS.override.md` in
preference to `AGENTS.md` in the working folder and at each level from
the repository root to that folder. Outside a repository, it checks the
working folder. No other instruction filenames are enabled. Codex can
inspect inactive `.codex/config.toml` layers for diagnostics, but managed
turns refuse active project configuration.
Host skill discovery is disabled. Enterprise policy still
applies. Managed Codex pins OpenAI's ChatGPT endpoint. If enterprise policy
conflicts with managed isolation, discovery or the turn
reports the conflict and tells the person what to check.

Tokamaq registers its own MCP server on managed turns with MCP; when the MCP
plugin is absent Tokamaq registers none. A repository's own `.codex/config.toml`
MCP servers are allowed because Codex loads them on `thread/start`, while the
person's own `~/.codex` registrations stay isolated. The CLI's shell
runs non-login commands with the Runner user's real `HOME` and the allowed
`PATH`, `SHELL` and `SSH_AUTH_SOCK` when present. On Unix, `ZDOTDIR` points
to the managed OS home so non-login zsh skips the person's `.zshenv`. The shell
receives the managed `CODEX_HOME` so nested Codex commands stay there. It
receives no managed `XDG_*`, MCP bearer, caller grant or provider keys.
Git and SSH see the user's usual home and configuration. The
Codex process itself keeps the managed home and receives the two turn
credentials to connect to Tokamaq.

Sign-in runs the vendor's `codex login --device-auth` in the same home. The
caller can poll for the vendor address and device code while login waits.
The copyable terminal command also uses device authorization and runs in
PowerShell on Windows. An explicit
browser sign-in interrupts any other Codex sign-in in progress on this
computer. Tokamaq does not handle the subscription token.

Run
`bun run test:live managed-codex --agent codex` to check a private Runner.
The harness uses the owner-only `tokamaq-solo-live` subfolder under the
existing `TOKAMAQ_LIVE_DATA_DIR` or `~/.local/share`. A signed-out run checks
discovery and the copyable command without starting login. Add `--sign-in`
to print the vendor's device address and code, finish sign-in within five
minutes, and continue to the managed turn. Add `--sign-out` with `--sign-in`
to sign out afterward if this run signed in and verify that the person's
own Codex stays signed in. The harness never prints the authorization query
or any token.

## If you change X, check Y

- The icon file: ai keeps only the viewBox and path outlines and paints them
  in the text colour (`plugins/ai/src/client/ui/agent-mark.tsx`).
- Codex is the agent that offers Mode; a new mode adds a menu item, a
  removed one hides the picker when none are left.
- Plan mode's proposed plan is drawn by ai's plan card (`ui/reply-cards.tsx`).
- `client` on `Info` and the `setClient` / `prepareManaged` / `signInManaged` / `managedSignInStatus`
  contract methods drive ai's picker setup row, `managed` tag, pre-clock download preparation,
  and device sign-in instructions (`plugins/ai/src/client/ui/agent-picker.tsx`, `plugins/ai/src/server/agents.ts`).

## Primitives used

None.

## Open questions

- Codex's `item/tool/requestUserInput` request is not supported yet
  (plugin README), so it has no screen.
