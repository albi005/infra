{ config, pkgs, ... }:
let
  clearAutorun = pkgs.writeShellApplication {
    name = "qbittorrent-clear-autorun";
    text = ''
      ${pkgs.python3}/bin/python3 - "${config.services.qbittorrent.profileDir}/qBittorrent/config/qBittorrent.conf" <<'PY'
      import sys

      path = sys.argv[1]
      try:
          with open(path, encoding="utf-8") as f:
              lines = f.read().splitlines()
      except FileNotFoundError:
          sys.exit(0)

      out = []
      skip = False
      for line in lines:
          stripped = line.strip()
          if stripped == "[AutoRun]":
              skip = True
              continue
          if skip and stripped.startswith("[") and stripped.endswith("]"):
              skip = False
          if not skip:
              out.append(line)

      with open(path, "w", encoding="utf-8") as f:
          f.write("\n".join(out) + "\n")
      PY
    '';
  };
in
{
  # https://openzfs.github.io/openzfs-docs/Getting%20Started/NixOS/index.html
  boot.supportedFilesystems = [ "zfs" ];
  boot.zfs.forceImportRoot = false;
  boot.zfs.extraPools = [ "zpool" ];

  # wait for zfs mounts before starting media services
  systemd.targets.zfs.before = [
    "qbittorrent.service"
    "jellyfin.service"
    "radarr.service"
    "sonarr.service"
  ];

  users.groups.media.gid = 1337;
  users.groups.media.members = [ "albi" ];

  environment.systemPackages = [
    pkgs.recyclarr
  ];

  services = {
    jellyfin.enable = true;
    jellyfin.group = "media";

    seerr.enable = true;

    sonarr.enable = true;
    sonarr.group = "media";

    radarr.enable = true;
    radarr.group = "media";

    prowlarr.enable = true;

    qbittorrent.enable = true;
    qbittorrent.group = "media";
    qbittorrent.webuiPort = 9797;
    qbittorrent.profileDir = "/media/services/qbittorrent";

    nginx = {
      enable = true;
      virtualHosts =
        let
          tailscaleToLocalhost = port: {
            locations."/".proxyPass = "http://127.0.0.1:${toString port}";
            locations."/".proxyWebsockets = true;
            listen = [
              {
                addr = "100.69.0.4";
                port = 80;
                ssl = false;
              }
            ];
          };
        in
        {
          "jellyfin.alb1.hu" = tailscaleToLocalhost 8096;
          "jellyseer.alb1.hu" = tailscaleToLocalhost 5055;
          "sonarr.alb1.hu" = tailscaleToLocalhost 8989;
          "radarr.alb1.hu" = tailscaleToLocalhost 7878;
          "prowlarr.alb1.hu" = tailscaleToLocalhost 9696;
          "torrent.alb1.hu" = tailscaleToLocalhost 9797;
        };
    };
  };

  virtualisation.oci-containers = {
    backend = "docker";
    containers = {
      flaresolverr = {
        image = "ghcr.io/flaresolverr/flaresolverr:latest";
        ports = [ "127.0.0.1:8191:8191" ];
      };
    };
  };

  systemd.services.qbittorrent.serviceConfig.ExecStartPre = [
    "${clearAutorun}/bin/qbittorrent-clear-autorun"
  ];
}
