{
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

  # `--operator=albi` is set globally in modules/base.nix (enabling tailscaled-set.service).
  systemd.services.t3code = {
    description = "T3 Code server";
    wantedBy = [ "multi-user.target" ];
    wants = [
      "network-online.target"
      "tailscaled.service"
      "tailscaled-set.service"
    ];
    after = [
      "network-online.target"
      "tailscaled.service"
      "tailscaled-set.service"
    ];
    path = [
      config.services.tailscale.package
      deepseek-harness
      nixos-unstable.codex
      pkgs.glib
      pkgs.nodejs
      pkgs.procps
      pkgs.xdg-utils
    ];
    preStart = ''
      for ((i = 0; i < 60; i++)); do
        if tailscale status --peers=false >/dev/null 2>&1 && tailscale serve status >/dev/null 2>&1; then
          exit 0
        fi
        sleep 1
      done
    '';
    environment = {
      HOME = "/home/albi";
      # Let xdg-mime / xdg-open resolve installed .desktop handlers (e.g. nemo.desktop) for "Open in File Manager".
      XDG_DATA_DIRS = "/home/albi/.local/share:/etc/profiles/per-user/albi/share:/run/current-system/sw/share";
    };
    serviceConfig = {
      User = "albi";
      Group = "users";
      WorkingDirectory = "/home/albi";
      # Export user runtime/bus env so ExternalLauncher can query DISPLAY/WAYLAND_DISPLAY via `busctl --user`
      # and launch/reveal paths in Nemo via xdg-open / org.freedesktop.FileManager1.
      ExecStart = pkgs.writeShellScript "t3code-serve" ''
        uid="$(${pkgs.coreutils}/bin/id -u)"
        export XDG_RUNTIME_DIR="/run/user/$uid"
        export DBUS_SESSION_BUS_ADDRESS="unix:path=/run/user/$uid/bus"
        exec ${t3code}/bin/t3 serve --tailscale-serve --tailscale-serve-port 3773
      '';
      Restart = "on-failure";
      RestartSec = 5;
    };
  };

  # Keep t3code-desktop in remote-only mode so it doesn't collide with systemd.services.t3code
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
