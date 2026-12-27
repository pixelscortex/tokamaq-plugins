# tokamaq-plugins

Plugins for Tokamaq, built against a Tokamaq checkout and installed into the
app's plugins folder. See `README.md` for setup and install.

## Working rules

- **Builds against a Tokamaq checkout.** `./setup.sh` links Tokamaq's packages
  from `../tokamaq` or `TOKAMAQ_DIR`. Read the SDK and builder there
  (`packages/sdk`, `packages/build/README.md`, `packages/server/PLUGINS.md`,
  `packages/server/src/plugin-skill.md`). Change Tokamaq in its own repository,
  never through the links.
- **Plugin layout.** `plugins/<id>/` with `plugin.ts`, `src/server`,
  `src/client`, and configs that extend Tokamaq's packages by name
  (`@tokamaq/sdk/tsconfig.server.json`, `@tokamaq/sdk/tsconfig.window.json`,
  `@tokamaq/ui/theme.css`). Commit the generated `src/server/_generated` and
  `src/client/_generated` files. `hello` is the reference example.
- **Design sync.** A plugin's design note is the `DESIGN.md` in its own folder.
  A change to what a plugin's screen looks like updates its `DESIGN.md` and its
  `App 1:1` page in Paper in the same piece of work, and checks the notes of
  every plugin it affects. The design rules live in Tokamaq's `design/README.md`.
- **Deleting.** Use `unlink` (or `rmdir` for an empty folder), or move a folder
  aside. Never `rm`.
- **Commits.** Plain messages in the owner's voice. No AI attribution, no
  co-author lines, no "Generated with" footers, in commits, PRs or comments.
- **Installing.** `./install.sh [--dev] [id...]`. Test against a throwaway
  folder (`TOKAMAQ_PLUGIN_DIR`, `TOKAMAQ_SERVER_DIR`) unless told to install
  into the owner's app.
- **Home.** This repository is the only copy of the plugins and their tests.
  Tokamaq has no `plugins/` folder. A package a plugin imports that Tokamaq
  does not install goes in `deps/package.json` (with `deps/bun.lock`).
- **Checks.** Run `./install.sh` into a throwaway folder first to generate
  the types for imports between plugins. Then run `bun run check` and
  `bun run test:all` with the pinned Bun. Use `bun run test:suite <name>`
  to run a single suite against the setup checkout.
  CI runs only `scripts/ci.sh` (lint, builds, types, unit tests). The server
  and browser suites run locally; put what you ran and its result in the PR.
  A change that also needs Tokamaq uses the same branch name in both
  repositories, and CI builds against that branch.
