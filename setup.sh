#!/usr/bin/env bash
# Links Tokamaq's packages from a Tokamaq checkout into node_modules, so the
# plugins here build and type-check against that checkout. Nothing is
# published yet; the checkout on disk is the source of the SDK and builder.
#
#   ./setup.sh                       uses ../tokamaq next to this repository
#   TOKAMAQ_DIR=/path ./setup.sh     uses that checkout
#
# Safe to run again: it only replaces its own links.
set -euo pipefail

repo="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
tokamaq="${TOKAMAQ_DIR:-$repo/../tokamaq}"

fail() {
  echo "setup: $1" >&2
  exit 1
}

[ -d "$tokamaq" ] || fail "no Tokamaq checkout at $tokamaq. Clone it there or set TOKAMAQ_DIR."
tokamaq="$(cd "$tokamaq" && pwd -P)"
[ -f "$tokamaq/packages/sdk/package.json" ] ||
  fail "$tokamaq is not a Tokamaq checkout (no packages/sdk). Set TOKAMAQ_DIR to one."
[ -d "$tokamaq/node_modules" ] && [ -e "$tokamaq/packages/build/node_modules/solid-js" ] ||
  fail "the Tokamaq checkout at $tokamaq has no installed dependencies. Run 'proto run bun -- install --frozen-lockfile' there first."

# The source must exist, and node_modules/<name> must be absent or a link:
# a real folder there (for example one written by `bun install`) is never
# replaced, so nothing is deleted.
check() {
  local path="$repo/node_modules/$1"
  [ -e "$2" ] || fail "the Tokamaq checkout at $tokamaq is missing $2. Run 'proto run bun -- install --frozen-lockfile' there."
  if [ -e "$path" ] && [ ! -L "$path" ]; then
    fail "$path is a real folder, not a link. Move it aside and run setup again."
  fi
}

# Makes node_modules/<name> a link to <target>.
link() {
  local name="$1" target path="$repo/node_modules/$1"
  target="$(cd "$2" && pwd -P)"
  mkdir -p "$(dirname "$path")"
  ln -sfn "$target" "$path"
  echo "  $name -> $target"
}

# Packages the plugins import that Tokamaq itself does not install. They are
# declared in deps/package.json, pinned by deps/bun.lock and installed there.
echo "Installing the plugins' own packages in deps/"
if command -v proto >/dev/null 2>&1; then
  (cd "$repo/deps" && proto run bun -- install --frozen-lockfile)
else
  (cd "$repo/deps" && bun install --frozen-lockfile)
fi

# Name in node_modules, then the folder in the checkout it links to.
# Tokamaq's own packages: the SDK, the builder, the UI kit and the runtime.
# Then the toolchain a plugin with a window imports or type-checks against,
# taken from the checkout's own installs so the versions always match what
# Tokamaq builds with. A plugin that imports anything else Tokamaq does not
# install adds it to deps/package.json (then run `bun install` in deps/).
links=(
  "@tokamaq/sdk" "packages/sdk"
  "@tokamaq/build" "packages/build"
  "@tokamaq/ui" "packages/ui"
  "@tokamaq/runtime" "packages/runtime"
  "solid-js" "packages/build/node_modules/solid-js"
  "@solidjs/web" "packages/build/node_modules/@solidjs/web"
  "tailwindcss" "packages/ui/node_modules/tailwindcss"
  "vite" "node_modules/vite"
  "@playwright/test" "node_modules/@playwright/test"
  "@types/node" "node_modules/@types/node"
  "typescript" "packages/sdk/node_modules/typescript"
  "vitest" "packages/build/node_modules/vitest"
  "jsdom" "packages/build/node_modules/jsdom"
  "@testing-library/dom" "packages/ui/node_modules/@testing-library/dom"
  "@testing-library/user-event" "packages/ui/node_modules/@testing-library/user-event"
  "@solidjs/vite-plugin" "packages/build/node_modules/@solidjs/vite-plugin"
  "@ui-sdk/core" "packages/ui/node_modules/@ui-sdk/core"
  "@ui-sdk/solid" "packages/ui/node_modules/@ui-sdk/solid"
)
# From deps/, not from the checkout.
own=(
  "@modelcontextprotocol/client" "deps/node_modules/@modelcontextprotocol/client"
  "marked" "deps/node_modules/marked"
  "@noble/ciphers" "deps/node_modules/@noble/ciphers"
  "@noble/hashes" "deps/node_modules/@noble/hashes"
  "@tokamaq-plugin/support" "deps/node_modules/@tokamaq-plugin/support"
)

# Check everything first, so a problem never leaves half the links changed.
for ((i = 0; i < ${#links[@]}; i += 2)); do
  check "${links[i]}" "$tokamaq/${links[i + 1]}"
done
for ((i = 0; i < ${#own[@]}; i += 2)); do
  check "${own[i]}" "$repo/${own[i + 1]}"
done

echo "Linking from the Tokamaq checkout at $tokamaq"
for ((i = 0; i < ${#links[@]}; i += 2)); do
  link "${links[i]}" "$tokamaq/${links[i + 1]}"
done
for ((i = 0; i < ${#own[@]}; i += 2)); do
  link "${own[i]}" "$repo/${own[i + 1]}"
done

echo "Tokamaq commit: $(git -C "$tokamaq" rev-parse --short HEAD 2>/dev/null || echo unknown)"
echo "Done. Build and install with ./install.sh [--dev] [id...]"
