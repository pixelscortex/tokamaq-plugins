# Plugin API v2: offline launch rehearsal (TKM-438)

Use this for **one stopped, local workspace on the same machine**. It is an offline
copy-and-switch tool, not an installer for a running app. It has no production
address, writes no user defaults, and does not upload data. Remote Fly volumes
and devices with different owners need separate, authorized exports. Never put
this whole release directory in a shared bucket: it includes private data.

## What must ship together

| Part | Input | Candidate |
| --- | --- | --- |
| Host | A known-good v1 set, or a previous v2 release | Server, Runner and plugin host from one v2 checkout, same target |
| SDK and references | Corresponding owners, generated references and original plugin builds | Rebuild against that same checkout; artifact format 2, matching owner + contract hashes |
| Workspace | Chat threads/messages, AI turns, steps, tasks, choices, profiles, subscriptions, grants and workspace accounts | Keep IDs, authors and transcript. Stop if linked records are missing, active turns remain or records fail the new schema |
| Private to this Runner | Code projects, worktrees, thread repositories and thread folder paths in the old workspace | Move under the bound workspace/member/plugin. Verify device and canonical folder grants. Keep Code record IDs; a Chat checkout keys off its thread |
| Short lived data | Reply capabilities, previous agent session handles, task directories, MCP sessions/returns, unfinished proxy sign-ins and turn keys | Retire on the staged copy. Start a new session or repeat incomplete sign-in. Existing server account secrets stay on the same machine |
| Publications | No v1 outbox; possible v2 retries | Refuse pending records or unsent bytes. Drain on the original build. Historical rejections produce a warning and remain fenced against retries |

The ten builds below are the supported set. Code Sync and extra builds are
**outside** this procedure; an unexpected set fails rather than dropping a plugin.
Keep the original complete and stopped. Do not mix v1 and v2 artifacts or copy
a v2 store back to a v1 executable. An old window must update before it can
bind a Runner database with a changed build hash.

## Build in a private scratch directory

From a clean plugin checkout, set `TOKAMAQ_DIR` to the matching runtime checkout
with its dependencies installed. Build the runtime first (including the offline
publication inspector). Use the pinned Bun. Never point `install.sh` at live data.

```sh
export TOKAMAQ_DIR=/absolute/path/to/runtime
export TRIAL="$(mktemp -d)"
cargo build --locked --manifest-path "$TOKAMAQ_DIR/Cargo.toml" -p server -p tokamaq-runner -p tokamaq-plugin-host -p tokamaq-db
./setup.sh
export TOKAMAQ_SERVER_DIR="$TRIAL/build-data"
export TOKAMAQ_PLUGIN_DIR="$TRIAL/builds"
./install.sh agent-proxy chat ai ai-profiles code claude codex antigravity mcp
proto run bun -- run check --launch
proto run bun -- scripts/migration/build.ts
```

The last command tests and builds the one-off reader against the checkout’s
actual database crate, offline, using the existing Cargo cache. The release
report records SDK version and source digests, all three binary digests, plugin
versions, permissions, artifact hashes and contract hashes. Store that report
with the two source revisions. A version number by itself is insufficient.

## Prove the transition with synthetic data

`OLD` contains only the previous trusted `bin/{tokamaq-server,tokamaq-runner,tokamaq-plugin-host}`
and `plugins/<id>/manifest.json` plus those builds’ assets. The test makes its
own data. It seeds a real v1 thread, checks the v2 transcript and local checkout,
exercises rollback and reinstall, and rejects the old request shape, stale builds
and changed data. The optional third argument writes the release fingerprints and
synthetic counts to a new file only after all checks pass.

```sh
proto run bun -- scripts/migration/rehearse.mjs "$OLD" "$TRIAL/builds" "$TRIAL/evidence.json"
```

## Rehearse a specific stopped copy

1. Drain running/queued turns, cleanup and outboxes. Stop writers and verify
   the server and Runner have exited; a missing discovery file alone is not proof.
   Freeze a backup of all app data, installed builds and original executables.
2. Make an owner-only `0700` directory `$TRIAL/releases`. Place a **copy** of
   that backup in `previous/{bin,plugins,data}` beneath it. `data/store` must be
   the embedded workspace store; `data/runner-db`, storage and app metadata go
   beside it. Use ordinary directories and files. Make the relative link
   `ln -s previous "$TRIAL/releases/current"`. For an explicitly empty launch
   use a new directory without `current`.
3. Create `$TRIAL/binding.json` for the actual principal. For embedded mode:
   `{"workspace":"local","member":"local","device":"device:local","grants":["/absolute/approved/project"]}`.
   Use only verified narrow roots (including worktree and Git data directories
   if needed); use `[]` when no folders are expected. Do not invent a missing
   device ID or authorize another device’s paths.
4. Prepare, review `candidate/release.json` and compare the before/after counts.
   `moved.*` and `retired.*` go to zero on verification; local counts include
   existing bindings. A first launch records the declared local grants. No new
   permissions are accepted over the previous set.

```sh
proto run bun -- scripts/migration/upgrade.ts prepare "$TRIAL/releases" candidate "$TRIAL/builds" "$TRIAL/binding.json"
proto run bun -- scripts/migration/upgrade.ts activate "$TRIAL/releases" candidate
```

Activation replaces one relative link. A launcher must resolve `current` once
and use that same release’s `bin`, `plugins` and `data`. This operation does not
change an existing desktop configuration or deploy anything.

## Recovery

Before opening the selected copy, roll back **the whole set**:

```sh
proto run bun -- scripts/migration/upgrade.ts rollback "$TRIAL/releases" candidate
```

A failed preparation leaves `current` untouched and may leave an unselected
private `.preparing-*` directory. Correct the cause and prepare again from
the frozen source with a new name. Reinstall uses the same procedure with the
current v2 release as input. If either copy has changed (even from opening the
database), the switch is refused: stop writers, preserve both copies and
reconcile new records or pending publications before preparing again. Do not
force the pointer back or discard the newer copy.
