{
  lib,
  pkgs,
  config,
  inputs,
  nixos-unstable,
  ...
}:
let
  t3code = inputs.nix-t3code.packages.${pkgs.stdenv.hostPlatform.system}.t3code-nightly;
  deepseek-harness = nixos-unstable.deepseek-harness;
in
{
  nix.settings = {
    substituters = [ "https://limwa.cachix.org" ];
    trusted-public-keys = [
      "limwa.cachix.org-1:W5n83EB/Sx7gd4XMc7hpSK6uDYzOd6ac8aMQ+Ye4i00="
    ];
  };

  environment.systemPackages = [
    t3code # `t3 pair`
    deepseek-harness # `dsh web`
    nixos-unstable.codex # `codex login`
    nixos-unstable.antigravity-cli # `agy login`, `agy usage --json`
  ];

  # Keep albi's systemd --user instance running at boot (without requiring login)
  # so t3code.service runs as a lingering user service and inherits XDG/D-Bus/PATH env.
  users.users.albi.linger = true;

  # `--operator=albi` is set globally in modules/base.nix (enabling tailscaled-set.service).
  systemd.user.services.t3code = {
    description = "T3 Code server";
    wantedBy = [ "default.target" ];
    # Don't let NixOS's default unit `path` emit Environment="PATH=...", which would clobber
    # the user manager's inherited PATH (needed for IDEs, Nemo, tailscale, codex, etc.).
    path = lib.mkForce [ ];
    unitConfig = {
      ConditionUser = "albi";
      StartLimitIntervalSec = 300;
      StartLimitBurst = 5;
    };
    serviceConfig = {
      WorkingDirectory = "%h";
      ExecStartPre = pkgs.writeShellScript "t3code-wait-tailscale" ''
        tailscale="${config.services.tailscale.package}/bin/tailscale"
        for ((i = 0; i < 60; i++)); do
          if "$tailscale" status --peers=false >/dev/null 2>&1 && "$tailscale" serve status >/dev/null 2>&1; then
            exit 0
          fi
          ${pkgs.coreutils}/bin/sleep 1
        done
      '';
      ExecStart = "${t3code}/bin/t3 serve --tailscale-serve --tailscale-serve-port 3773";
      KillMode = "mixed";
      OOMPolicy = "continue";
      Restart = "always";
      RestartSec = 5;
      CPUWeight = 1000;
      IOWeight = 1000;
      MemoryLow = "1536M";
      OOMScoreAdjust = 100;
    };
  };

  # Keep t3code-desktop in remote-only mode so it doesn't collide with the t3code user service
  # over ~/.t3/userdata/server-owner.sqlite, while keeping desktop-settings.json writable.
  home-manager.users.albi =
    { lib, ... }:
    {
      home.activation.t3codeDesktopSettings = lib.hm.dag.entryAfter [ "writeBoundary" ] ''
        run ${pkgs.writeShellScript "t3code-desktop-settings" ''
          set -euo pipefail
          settings="$HOME/.t3/userdata/desktop-settings.json"
          mkdir -p "$(dirname "$settings")"
          tmp="$(mktemp "$(dirname "$settings")/.desktop-settings.XXXXXX")"
          if [ -f "$settings" ] && ${pkgs.jq}/bin/jq -e . "$settings" >/dev/null 2>&1; then
            ${pkgs.jq}/bin/jq '.localEnvironmentEnabled = false' "$settings" > "$tmp"
          else
            printf '{"localEnvironmentEnabled":false}\n' > "$tmp"
          fi
          mv "$tmp" "$settings"
        ''}
      '';
    };
}
