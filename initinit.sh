#!/usr/bin/env bash
set -euo pipefail

# shellcheck disable=SC2016
nix-shell -p git bun neovim helix nixd nano --run '
  set -euo pipefail
  tmp=$(mktemp -d)
  trap "rm -rf \"$tmp\"" EXIT
  git clone --depth=1 https://github.com/albi005/infra.git "$tmp"
  bun install --production --cwd "$tmp/shell" --frozen-lockfile --silent
  bun "$tmp/shell/src/cli.ts" init
'
