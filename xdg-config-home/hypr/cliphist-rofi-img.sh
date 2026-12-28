#!/usr/bin/env bash

# From https://github.com/sentriz/cliphist/blob/d5b5c4a17247e57464e59cfa1279d2369e7b3067/contrib/cliphist-rofi-img

set -euo pipefail

tmp_dir="${XDG_RUNTIME_DIR:-/tmp}/cliphist-rofi"

if [[ -n "${1:-}" ]]; then
    cliphist decode <<<"$1" | wl-copy
    exit 0
fi

rm -rf "$tmp_dir"
mkdir -p "$tmp_dir"

cliphist list | gawk -v dir="$tmp_dir" '
/^[0-9]+\s<meta http-equiv=/ { next }
match($0, /^([0-9]+)\s(\[\[\s)?binary.*(jpg|jpeg|png|bmp|webp)/, grp) {
    out = dir "/" grp[1] "." grp[3]
    system("printf \"%s\\t\" " grp[1] " | cliphist decode >\"" out "\"")
    print $0 "\0icon\x1f" out
    next
}
1
'
