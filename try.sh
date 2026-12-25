#!/usr/bin/env bash
# Runs a throwaway Tokamaq beside the installed one, with this checkout's plugins.
#
#   ./try.sh                    build the desktop defaults and open a copy named "try"
#   ./try.sh diff code chat     a copy named "diff" with only these plugins
#   ./try.sh diff code          while "diff" runs: rebuild code and reload it there
#   ./try.sh --copy real code   start from your app's threads, projects, plugins and sign-ins
#   ./try.sh --list             the copies that exist
#   ./try.sh --stop diff        quit it and delete everything it stored
#
# The command waits until the copy quits, then deletes it. --keep keeps its data
# for the next run. The installed app, its data and its plugins are never touched.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")"
if command -v proto >/dev/null 2>&1; then
  exec proto run bun -- scripts/try.ts "$@"
fi
exec bun scripts/try.ts "$@"
