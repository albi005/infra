# Pull-based NixOS GitOps via comin (https://github.com/nlewo/comin).
#
# Workflow:
#   - Machines track `main`.
#   - To test changes on one host, push a `host/<hostname>`
#     branch. comin activates it with `nixos-rebuild test`, which doesn't update boot entries.
#   - Merge a PR into `main` (GitHub auto-deletes `host/<hostname>`) and the host
#     automatically returns to `main`.
{
  config,
  lib,
  inputs,
  ...
}:
{
  # needed because of some legacy bullshit comin decided to support.
  # https://github.com/nlewo/comin/pull/214
  # https://app.t3.codes/59a92161-dd99-45ad-8905-015181e1e181/22e9f998-ce2b-48a2-89cb-b22f9580ee40
  # comin uses `lib.mkPackageOption pkgs "comin" { };`, which requires the comin package to be in nixpkgs.
  # this overlay adds it
  nixpkgs.overlays = [ inputs.comin.overlays.default ];

  services.comin = {
    enable = lib.mkDefault true;

    remotes = [
      {
        name = "origin";
        url = "https://github.com/albi005/infra.git";
        # Disable automatic polling on `water` as it's a laptop and might be on mobile data
        poller.period = if config.networking.hostName == "water" then 0 else 300;
        branches = {
          testing = {
            name = "host/${config.networking.hostName}";
          };
        };
      }
    ];

    # Keep Prometheus metrics bound to localhost (default is 0.0.0.0:4243,
    # which would be exposed on hosts with the firewall disabled like `slime`).
    exporter.listen_address = "127.0.0.1";

    # Bound retained profiles/boot entries so automatic updates don't fill disk.
    retention = {
      deployment_boot_entry_capacity = 3;
      deployment_successful_capacity = 3;
      deployment_any_capacity = 5;
    };
  };

  # Avoid Nix's GC/eval temproot race where GC deletes a .drv mid-evaluation
  # and leaves comin stuck on a failed eval until the next commit or restart.
  systemd.services.nh-clean =
    lib.mkIf (config.services.comin.enable && config.programs.nh.clean.enable)
      {
        conflicts = [ "comin.service" ];
        unitConfig = {
          OnSuccess = "comin.service";
          OnFailure = "comin.service";
        };
      };
}
