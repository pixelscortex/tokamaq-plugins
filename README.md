# tokamaq-plugins

The plugins for [Tokamaq](https://github.com/pixelscortex/tokamaq). The app
ships with no plugins: it loads whatever builds are in its **plugins folder**.
This repository builds and installs `chat`, `ai`, `code`, `claude`, `codex`,
`basic-auth`, `agent-proxy` and `ai-profiles`, plus the `hello` example.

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

## Install

```sh
./install.sh                # build and install every plugin
./install.sh hello          # only the named plugins
./install.sh --dev hello    # into the dev (debug) build's plugins folder
```

For each plugin it builds `plugins/<id>`, then places the build at
`<plugins folder>/<id>`, replacing what was there. Owners are built and
reloaded before the plugins that depend on them. If any build fails, nothing
is copied and the installed builds keep working.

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

`bun run test` still runs just the plugin unit tests. Set `TOKAMAQ_DIR` for
both setup and tests if the checkout is somewhere other than `../tokamaq`.
The runner prints the checkout commit and builds missing debug binaries there.
Set `TOKAMAQ_SERVER_BIN`, `TOKAMAQ_RUNNER_BIN`, or `TOKAMAQ_PLUGIN_HOST_BIN`
to use a different build.

Suites run one at a time and use fake agents. Each gets a fresh folder under
the system temp directory for data, plugins and CLI configuration. The
runner removes it on success and prints its path on failure.

- `agent-routing`: Runner host isolation, reloads, channel routing and turn limits.
- `agent-proxy-server`: sign-in, company management and proxy requests against the Runner and cloud server builds.
- `ai-profiles-server`: profile management and persistence against both server builds.
- `code-sync`: records the creator’s Git base, clones or adopts member copies, and runs turns in those copies.
- `code-sync-story`: follows one thread across three Runners and tests copy, transfer and turn interruptions.
- `code-sync-random`: checks version trees, hand edits and convergence after seeded edits and Runner interruptions. Set `SEED` to replay a run, or `ROUNDS=200` for a longer run.
- `code-sync-measure` (opt-in): measures catch-up for many files and large packs, including before a turn.
- `starter`: loads all eight plugins and stores a Chat message in a fresh installation.
- `chat-schema`: upgrades the legacy Chat schema and reads the original assistant message after restart.
- `measure-first-text` (opt-in): measures time to first text with replay agents.
- `measure-linux-memory` (opt-in, Linux only): samples Runner plugin host memory from `/proc`.

The Runner and cloud Vitest suites build the cloud server and plugin host on
demand. Set `TOKAMAQ_CLOUD_SERVER_BIN` and `TOKAMAQ_CLOUD_PLUGIN_HOST_BIN` to
use prebuilt cloud binaries. Run the measurements by name; they do not run in
`test:all` or `test:server`.

### Solo live tests

After setup, run a private desktop Runner on loopback with a temporary store,
plugin builds, and a one-commit Git repository. The default uses the replay
agent, with no account or API calls.

```sh
bun run solo:live smoke
bun run solo:live restart
bun run solo:live stop
bun run solo:live gate
bun run solo:live plugin-reload
bun run solo:live plugin-reload --real both
bun run solo:live smoke --real codex   # or claude
bun run solo:live smoke --real both
bun run solo:live gate --real both
bun run solo:live gate --real both --reverse
bun run solo:live smoke --keep
```

`smoke` checks that the turn finished, the agent added `SOLO-OK` to `notes.txt`,
and Code lists the edit. `restart` repeats smoke with the replay agent and
checks the thread, messages and change after reopening the same store. `stop`
runs two replay turns in the same repository, stops the one that has a child
and grandchild, and checks that the other turn still finishes and writes its
edit. If the first turn ignores Stop, the harness requests Force stop after
the app's deadline. `gate` starts two threads through Chat's default worktree
hook, stops A and checks its process tree is gone within eight seconds, and
verifies B can finish and run again after a restart. It also checks each turn's
patch, the untouched parent checkout, and the notice when deleting dirty B.
The evidence includes both worktree paths, branches, and final file contents.
With `--real both`, Codex runs A and Claude runs B; the gate waits for A to
launch `sleep 300` before starting B. Add `--reverse` to swap the two CLIs.

`plugin-reload` needs core [PR #377](https://github.com/pixelscortex/tokamak/pull/377).
It uses an empty folder directly. The agent scaffolds and loads `abc`, the
harness checks that a syntax error and an unversioned permission change leave
the installed build working, then restarts the Runner. The agent fixes the
source and the restored query subscription updates without another restart.
The evidence includes PIDs, revision hashes, problem diagnostics and query
results. The harness checks the agent's loader exit and success line against
the private Runner's catalog before calling `abc/hello:ping`. A failed real
turn step lists its tools, commands and exit codes, recognized output tails,
plugin files and catalog functions. `--real both` runs the whole scenario
once per CLI with separate private Runners.

Real mode uses the signed-in CLIs on macOS and requires a model on the harness's
inexpensive allowlist. It may incur provider charges. The CLI can write in its
fixture or worktree, its scratch state, and its temporary directory. Runner
diagnostics print only recognized status events. Other error text is scrubbed
for common credential formats and field names, but redaction
cannot recognize arbitrary secrets. A failed real agent step also prints the
names of variables passed to the CLI. Use `--keep` to save the scratch folder
for inspection. The temporary link to the Codex sign-in file is removed even
when keeping the folder.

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
be free; set `TOKAMAQ_E2E_PORT` to override 1420. Set `TOKAMAQ_SCREENS` to an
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
