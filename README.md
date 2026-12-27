# tokamaq-plugins

The official plugins monorepo for [Tokamaq](https://github.com/pixelscortex/tokamaq).
The app ships with no plugins: it loads whatever builds are in its **plugins folder**.
The desktop defaults are `chat`, `ai`, `code`, `claude`, `codex`, `antigravity`
and `mcp`. Agent Proxy, AI Profiles Code Sync, and [Sandbox](workers/sandbox/README.md) are opt-in.

For the API v2 launch set, follow the [stopped-copy upgrade and recovery guide](scripts/migration/README.md)
before replacing existing builds. Code Sync is outside that migration.

## Set up

You need [proto](https://moonrepo.dev/proto) (or Bun 1.4.4) and a Tokamaq
checkout with its dependencies installed. The plugins build against that
checkout.

```sh
# Next to this repository, as ../tokamaq (or anywhere, then set TOKAMAQ_DIR)
git clone https://github.com/pixelscortex/tokamaq ../tokamaq
(cd ../tokamaq && proto run bun -- install --frozen-lockfile)

./setup.sh                          # links ../tokamaq
TOKAMAQ_DIR=/path/to/tokamaq ./setup.sh
```

`setup.sh` links `@tokamaq/sdk`, `@tokamaq/build`, `@tokamaq/ui` and
`@tokamaq/runtime`, plus the plugins' build and test dependencies, into `node_modules`.
Packages a plugin uses that Tokamaq does not install are
declared in `deps/package.json`; setup installs them there from `deps/bun.lock`
and links them too. This includes `marked` and the local package with shared
path helpers. Run it again after moving the checkout; it only replaces its own links.

This repository is the only home of the plugins: Tokamaq no longer has a
`plugins/` folder.

## Keep Code and Chat in sync with Paper

The [component sheet](https://app.paper.design/file/01M71V1GDSWDYPVJ0VPPF6TVNZ/Pa1K)
and the Chat, AI and Code App 1:1 screens share instances. A Paper link identifies
the Solid export; it does not apply design edits to Git or run Solid in Paper.

1. Set `TOKAMAQ_SCREENS` to an existing empty folder and run
   `proto run bun -- run test:suite browser -- code-steering.spec.ts --project=chromium`.
   Compare the PNGs and measured trees with the App 1:1 pages. The fixture
   uses two disposable repositories and a simulated CLI.
2. Update the linked component in place, preserving its element IDs, and review
   every affected instance. Use the app's `e2e/paper-html.ts` for the surrounding
   frame. Replace static copies of shared parts with instances. Update the plugin's
   DESIGN.md only after comparing both sides.

## Install

```sh
./install.sh                          # install the desktop defaults
./install.sh agent-proxy ai-profiles  # add AI Profiles and its proxy
./install.sh --dev ai                 # only AI, into the dev build
```

For each plugin it builds `plugins/<id>`, then places the build at
`<plugins folder>/<id>`, replacing what was there. Owners are built and
reloaded before the plugins that depend on them. If any build fails, nothing
is copied and the installed builds keep working. Changing a plugin's permissions
requires a new version. The installer checks the installed manifest before
replacing any folder and restores the batch on disk if a live reload fails.
The desktop MCP build uses a separate `+desktop` version with only local tool
permissions. Server builds retain their hosted MCP permissions.

If Tokamaq is running, the script asks it to reload each plugin, so the change
shows without a restart. Otherwise the plugins load at the next start. The
script never starts or quits the app. It prints the plugins folder, the result
of each reload and the Tokamaq commit it built against: an app older than that
commit may fail to load the build.

The plugins folder is `~/Library/Application Support/com.pixelscortex.Tokamaq/plugins`
(`com.pixelscortex.Tokamaq.dev` with `--dev`). Override it with
`TOKAMAQ_PLUGIN_DIR`, and the app's data folder (where a running app keeps its
control credential) with `TOKAMAQ_SERVER_DIR`.

This script is a stopgap until Tokamaq has its own installer. The app knows
nothing about it; the plugins folder is the only thing they share.

## Try a change without touching your app

```sh
./try.sh                 # the desktop defaults, in a copy named "try"
./try.sh diff chat code  # another copy beside it, with only these plugins
./try.sh diff code       # while "diff" is open: rebuild Code and reload it there
./try.sh --copy real code # start from your own threads, projects, plugins and sign-ins
./try.sh --list
./try.sh --stop diff     # quit it and delete what it stored
```

Each copy is a clone of `/Applications/Tokamaq.app` (or `TOKAMAQ_APP`) with its own data,
plugins, saved servers and theme. The command waits until the copy quits and then
deletes it; `--keep` keeps its data for the next run. The installed app is only read.

`--copy` clones the installed app's data while it runs; the clone takes no extra disk space.
Agents stay signed in because the sign-in folder is shared, so signing out in the copy signs out
your app too. MCP servers are left out. The copied threads point at your real folders: an agent
you run there changes real files, though the copy cannot remove your app's worktrees. Turns that
were running and messages that were queued stay with your app; the copy shows them as interrupted.
Run `./install.sh`
when you want the change in your own app. macOS only.

## Releases

Each [GitHub release](https://github.com/pixelscortex/tokamaq-plugins/releases)
contains one built archive per plugin and a `plugins.json` index with checksums
and the Tokamaq commit used for the build.

To publish, open **Actions → Release plugins → Run workflow**. Enter a new tag
(such as `v0.1.0-dev.1`) and choose the Tokamaq ref to build against (defaults to
`main`).

Once the app installer is available, install a release from Settings → Plugins →
Install from GitHub.

## Check

After setup, build once to generate the types for imports between plugins.
Use a temporary install folder for local checks:

```sh
d=$(mktemp -d)
TOKAMAQ_SERVER_DIR="$d/data" TOKAMAQ_PLUGIN_DIR="$d/plugins" ./install.sh
proto run bun -- run check
proto run bun -- run test
```

## Tests

After setup, use the pinned Bun to run the suites:

```sh
proto run bun -- run test:all                # unit, server and browser suites
proto run bun -- run test:server             # server-backed suites and replay privacy
proto run bun -- run test:suite chat-threads # one suite by name
```

CI runs `scripts/ci.sh` on every pull request: lint, a build of every plugin,
generated files, types and unit tests. Everything that starts a real Tokamaq
runs locally.

### Some plugins, isolated

Check that plugins still build and start together, with nothing else installed:

```sh
bun node_modules/@tokamaq/build/src/plugin.ts check plugins/code --with chat
```

It uses the installed app's Runner on temporary data, and builds copies, so
neither the app nor this checkout changes. To test what they do together, write
a test with `startTokamaq`, as `tests/together/code-chat.test.ts` does for Code
and Chat, and run it with `bun test tests/together`. The API and its limits are
in Tokamaq's `packages/build/README.md`.

`bun run test` still runs just the plugin unit tests. Set `TOKAMAQ_DIR` for
both setup and tests if the checkout is somewhere other than `../tokamaq`.
The runner prints the checkout commit and builds missing debug binaries there.
Set `TOKAMAQ_SERVER_BIN`, `TOKAMAQ_RUNNER_BIN`, or `TOKAMAQ_PLUGIN_HOST_BIN`
to use a different build.

The Claude and Codex unit tests feed recorded lines to the production decoders.
The server and browser suites seed turns through the plugins' own production functions. Each suite gets a fresh folder under
the system temp directory for data, plugins and CLI configuration. The
runner removes it on success and prints its path on failure.

- `together`: chosen plugins alone on a Runner, starting with Code and Chat.
- `agent-routing`: Runner host isolation, incompatible providers, reloads and crash recovery with no CLI.
- `agent-proxy-server`: sign-in, company management and proxy requests against the Runner and cloud server builds.
- `ai-profiles-server`: profile management and persistence against both server builds.
- `code-sync`: records the creator’s Git base, clones or adopts member copies, and runs turns in those copies.
- `code-sync-story`: follows one thread across three Runners and tests copy, transfer and turn interruptions.
- `code-sync-random`: checks version trees, hand edits and convergence after seeded edits and Runner interruptions. Set `SEED` to replay a run, or `ROUNDS=200` for a longer run.
- `code-sync-measure` (opt-in): measures catch-up for many files and large packs, including before a turn.
- `starter`: loads all eight plugins and stores a Chat message in a fresh installation.
- `chat-schema`: upgrades the legacy Chat schema and reads the original assistant message after restart.
- `measure-linux-memory` (opt-in, Linux only): samples idle Runner plugin host memory from `/proc`.

The Runner and cloud Vitest suites build the cloud server and plugin host on
demand. Set `TOKAMAQ_CLOUD_SERVER_BIN` and `TOKAMAQ_CLOUD_PLUGIN_HOST_BIN` to
use prebuilt cloud binaries. Run the measurements by name; they do not run in
`test:all` or `test:server`.

### Solo live tests

After setup, run the signed-in Claude Code and Codex CLIs against a private
macOS desktop Runner. The suite picks inexpensive models and runs serially.
Offline suites do not contact these CLIs.

```sh
bun run test:live
bun run test:live stop --agent claude
bun run test:live smoke --keep
```

The full run checks edits and Code diffs, Stop and descendant processes,
Ask first approvals, plugin loading and MCP calls on both revisions, OAuth
proxy calls, credential isolation, delegation in both directions, and state
after restart. It prints a step table and how many prompts reached the CLIs.
An unavailable login or failed assertion exits nonzero. Use `--keep` to retain
the private Runner's files; the temporary Codex login link is always removed.

### Browser suite

The browser suite builds these plugins and serves a production build of the
Tokamaq app. It uses Node.js for Playwright. Install Chromium and WebKit once
from the linked Tokamaq checkout, then run the suite from this repository:

```sh
(cd "${TOKAMAQ_DIR:-../tokamaq}" && proto run bun -- x playwright install --no-shell chromium webkit)
proto run bun -- run test:e2e
proto run bun -- run test:suite browser -- chat.spec.ts --project=chromium
```

On Linux add `--with-deps` to the Playwright install command. The default runs
both Chromium and WebKit with one worker. Ports 1420, 1421, 43123 and 43124 must
be free. When another checkout is testing, set `TOKAMAQ_E2E_PORT=45200` to use that port and
the three after it instead. Set `TOKAMAQ_SCREENS` to an
output directory to enable the screenshot specs. Failure traces and the HTML
report are under `.ci-results/playwright*`.

## Layout

- `plugins/<id>/`: one plugin per folder, named by its id, with its
  `DESIGN.md`. `hello` is the smallest working example: one server function
  and one page that shows its result.
- `setup.sh`, `install.sh`: the two commands above. The work is in `scripts/`.
- `deps/`: packages the plugins import that Tokamaq does not install, with
  their own lockfile. `setup.sh` installs and links them.
- `tests/`: the server, runner and browser suites, run against a Tokamaq
  checkout by `scripts/suites.ts`.
