{
  lib,
  pkgs,
  inputs,
  nixos-unstable,
  ...
}:
let
  system = pkgs.stdenv.hostPlatform.system;
  shellPkgs = import ../shell {
    inherit lib pkgs nixos-unstable;
    astalPkgs = inputs.astal.packages.${system};
  };
in
{
  home-manager.users.albi = {
    home.packages = [
      shellPkgs.desktopShell
      shellPkgs.desktopShellCtl
    ];

    systemd.user.services.desktop-shell = {
      Unit = {
        Description = "Desktop shell (Bun + Effect v4 + GTK4 + Astal)";
        PartOf = [ "graphical-session.target" ];
        After = [ "graphical-session.target" ];
      };

      Service = {
        ExecStart = "${shellPkgs.desktopShell}/bin/desktop-shell";
        Restart = "on-failure";
        RestartSec = 1;
        TimeoutStopSec = 3;
      };

      Install = {
        WantedBy = [ "graphical-session.target" ];
      };
    };
  };
}
