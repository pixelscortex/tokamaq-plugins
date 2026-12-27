#!/usr/bin/env bash
# What CI checks, runnable here too: lint, a build of every plugin, generated
# files, types and unit tests. Run ./setup.sh first. Nothing is installed.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."
if command -v proto >/dev/null 2>&1; then bun=(proto run bun --); else bun=(bun); fi

echo "== Lint"
"$(dirname "$(dirname "$(realpath node_modules/@tokamaq/sdk)")")/node_modules/.bin/oxlint" --quiet plugins scripts tests

echo "== Build every plugin"
before=$(git diff --name-only -- 'plugins/*/_generated/*')
out=$(mktemp -d)
ids=()
for descriptor in plugins/*/plugin.ts; do ids+=("$(basename "$(dirname "$descriptor")")"); done
TOKAMAQ_PLUGIN_DIR="$out/plugins" TOKAMAQ_SERVER_DIR="$out/data" "${bun[@]}" scripts/install.ts "${ids[@]}"

echo "== Generated files"
if [ -n "${CI:-}" ] || [ -z "$before" ]; then
  git diff --exit-code --stat -- 'plugins/*/_generated/*' ||
    { echo "The build changed generated files. Commit them." >&2; exit 1; }
fi

echo "== Types"
"${bun[@]}" run check
echo "== Unit tests"
"${bun[@]}" run test
