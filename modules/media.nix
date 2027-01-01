{
  config,
  lib,
  pkgs,
  ...
}:
let
  # qBittorrent runs this when a torrent finishes. Instead of waiting for
  # Radarr/Sonarr's one-minute "check for finished downloads" poll, nudge the
  # matching *arr app to refresh immediately.
  arrRefreshHook = pkgs.writeShellApplication {
    name = "arr-refresh-on-finished";
    runtimeInputs = [ pkgs.curl ];
    text = ''
      category="''${1:-}"

      refresh() {
        local port="$1"
        local key="$2"
        if [ -n "$key" ]; then
          curl -fsS --max-time 10 \
            -X POST "http://127.0.0.1:$port/api/v3/command" \
            -H "X-Api-Key: $key" \
            -H "Content-Type: application/json" \
            --data '{"name":"RefreshMonitoredDownloads"}' \
            >/dev/null || true
        fi
      }

      case "$category" in
        movies) refresh 7878 "''${RADARR_API_KEY:-}" ;;
        shows) refresh 8989 "''${SONARR_API_KEY:-}" ;;
      esac
    '';
  };

  # Patch the existing qBittorrent.conf in place at service start so the
  # "Run external program on torrent finished" hook stays configured without
  # overwriting the rest of qBittorrent's (possibly UI-managed) settings.
  qbittorrentAutorunConfig = pkgs.writeShellApplication {
    name = "qbittorrent-autorun-config";
    text = ''
      ${pkgs.python3}/bin/python3 - "${config.services.qbittorrent.profileDir}/qBittorrent/config/qBittorrent.conf" "${arrRefreshHook}/bin/arr-refresh-on-finished %L" <<'PY'
      import os
      import sys

      path, program = sys.argv[1], sys.argv[2]

      try:
          with open(path, encoding="utf-8") as f:
              lines = f.read().splitlines()
      except FileNotFoundError:
          lines = []

      def is_header(line):
          stripped = line.strip()
          return stripped.startswith("[") and stripped.endswith("]")

      out = []
      i = 0
      found = False
      while i < len(lines):
          if lines[i].strip() == "[AutoRun]":
              found = True
              out.append("[AutoRun]")
              i += 1
              seen_enabled = False
              seen_program = False
              while i < len(lines) and not is_header(lines[i]):
                  key = lines[i].split("=", 1)[0].strip()
                  if key == "enabled":
                      if not seen_enabled:
                          out.append("enabled=true")
                          seen_enabled = True
                  elif key == "program":
                      if not seen_program:
                          out.append("program=" + program)
                          seen_program = True
                  else:
                      out.append(lines[i])
                  i += 1
              if not seen_enabled:
                  out.append("enabled=true")
              if not seen_program:
                  out.append("program=" + program)
              continue
          out.append(lines[i])
          i += 1

      if not found:
          if out and out[-1].strip() != "":
              out.append("")
          out += ["[AutoRun]", "enabled=true", "program=" + program]

      tmp = path + ".tmp"
      with open(tmp, "w", encoding="utf-8") as f:
          f.write("\n".join(out) + "\n")
      if os.path.exists(path):
          os.chmod(tmp, os.stat(path).st_mode & 0o777)
      os.replace(tmp, path)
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

  # Secrets file: RADARR_API_KEY=... (and SONARR_API_KEY=... for Sonarr)
  systemd.services.qbittorrent.serviceConfig = {
    EnvironmentFile = [ "-/home/albi/secrets/arr-refresh.env" ];
    ExecStartPre = lib.mkAfter [ "${qbittorrentAutorunConfig}/bin/qbittorrent-autorun-config" ];
  };
}
