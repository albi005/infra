{ pkgs, nixos-unstable, ... }:
let
  bun = nixos-unstable.bun;
in
{
  environment.systemPackages = [
    (pkgs.writeShellScriptBin "dev" ''
      set -euo pipefail

      shell_dir="''${INFRA_DIR:-$HOME/src/infra}/shell"
      lock_file="$shell_dir/bun.lock"
      stamp_file="$shell_dir/node_modules/.lock-hash"

      if [[ ! -f "$shell_dir/src/cli.ts" ]]; then
        echo "Error: $shell_dir/src/cli.ts not found." >&2
        exit 1
      fi

      lock_hash=$(${pkgs.coreutils}/bin/sha256sum "$lock_file" | ${pkgs.coreutils}/bin/cut -d' ' -f1)
      if [[ ! -d "$shell_dir/node_modules" ]] || [[ "$(${pkgs.coreutils}/bin/cat "$stamp_file" 2>/dev/null || true)" != "$lock_hash" ]]; then
        ${bun}/bin/bun install --production --cwd "$shell_dir" --frozen-lockfile --silent
        printf '%s\n' "$lock_hash" > "$stamp_file"
      fi

      exec ${bun}/bin/bun "$shell_dir/src/cli.ts" "$@"
    '')

    # Lazy-loaded by bash-completion on first `dev <Tab>` (zero shell startup cost,
    # automatically picks up new subcommands/flags without rebuilding NixOS).
    (pkgs.writeTextDir "share/bash-completion/completions/dev" ''
      if command -v dev >/dev/null 2>&1; then
        eval "$(dev --completions bash 2>/dev/null)"
      fi
    '')
  ];
}
