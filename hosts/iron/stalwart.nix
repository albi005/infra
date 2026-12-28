# Stalwart 1.x JMAP server + Bulwark Webmail + two-way Migadu IMAP sync on iron.
# Public endpoints are exposed via cloudflared:
#   jmap.alb1.hu -> http://127.0.0.1:10011 (Stalwart JMAP + WebUI)
#   mail.alb1.hu -> http://127.0.0.1:10012 (Bulwark Webmail)
# No public mail ports (25/465/587/993) are opened on iron.
#
# Note: NixOS's `services.stalwart` module is still pinned to 0.15.5; Stalwart 1.x
# stores all server config in its DataStore (PostgreSQL) with only a minimal
# `/var/lib/stalwart/config.json` pointer on disk, managed via WebUI or `stalwart-cli`.
{
  lib,
  pkgs,
  nixos-unstable,
  ...
}:
let
  stalwartPkg = nixos-unstable.stalwart_1;
  stalwartCli = nixos-unstable.stalwart-cli;

  mbsyncRun = pkgs.writeShellApplication {
    name = "mbsync-run";
    runtimeInputs = [
      pkgs.isync
      pkgs.util-linux
    ];
    text = ''
      exec flock -w 120 /var/lib/mbsync/sync.lock \
        mbsync -c "''${CREDENTIALS_DIRECTORY}/mbsyncrc" "$@"
    '';
  };
in
{
  services.postgresql = {
    ensureDatabases = [ "stalwart" ];
    ensureUsers = [
      {
        name = "stalwart";
        ensureDBOwnership = true;
      }
    ];
  };

  users.users.stalwart = {
    group = "stalwart";
    home = "/var/lib/stalwart";
    isSystemUser = true;
  };
  users.groups.stalwart = { };

  users.users.mbsync = {
    group = "mbsync";
    home = "/var/lib/mbsync";
    isSystemUser = true;
  };
  users.groups.mbsync = { };

  environment.systemPackages = [
    stalwartPkg
    stalwartCli
  ];

  systemd.tmpfiles.rules = [
    "d /var/lib/stalwart 0750 stalwart stalwart -"
    "d /var/lib/stalwart/blobs 0750 stalwart stalwart -"
    "d /var/lib/mbsync 0700 mbsync mbsync -"
    "d /var/lib/bulwark 0750 1001 0 -"
    "d /var/lib/bulwark/settings 0750 1001 0 -"
    "d /var/lib/bulwark/admin 0750 1001 0 -"
    "d /var/lib/bulwark/admin-state 0750 1001 0 -"
    "d /var/lib/bulwark/telemetry 0750 1001 0 -"
    "d /var/lib/bulwark/plugin-secrets 0700 1001 0 -"
    "d /var/lib/bulwark/version-check 0750 1001 0 -"
    "d /var/lib/bulwark/license 0750 1001 0 -"
  ];

  systemd.services.stalwart = {
    description = "Stalwart Server (1.x)";
    wantedBy = [ "multi-user.target" ];
    after = [
      "local-fs.target"
      "network-online.target"
      "postgresql.service"
    ];
    wants = [ "network-online.target" ];
    requires = [ "postgresql.service" ];

    environment = {
      # Keep bootstrap/recovery mode strictly on an untunneled loopback port (never 0.0.0.0:8080 or :10011).
      STALWART_RECOVERY_MODE_BIND = "127.0.0.1";
      STALWART_RECOVERY_MODE_PORT = "10099";
    };

    serviceConfig = {
      Type = "notify";
      LimitNOFILE = 65536;
      KillMode = "process";
      KillSignal = "SIGINT";
      Restart = "on-failure";
      RestartSec = 5;
      SyslogIdentifier = "stalwart";

      ExecStart = "${lib.getExe stalwartPkg} --config=/var/lib/stalwart/config.json";
      ExecReload = "${pkgs.coreutils}/bin/kill -HUP $MAINPID";

      User = "stalwart";
      Group = "stalwart";
      StateDirectory = "stalwart";
      CacheDirectory = "stalwart";
      ReadWritePaths = [
        "/var/lib/stalwart"
        "/run/postgresql"
      ];

      # Hardening (matching upstream stalwart.service, without privileged port caps).
      UMask = "0077";
      NoNewPrivileges = true;
      DeviceAllow = [ "" ];
      LockPersonality = true;
      PrivateDevices = true;
      PrivateTmp = true;
      ProcSubset = "pid";
      ProtectClock = true;
      ProtectControlGroups = true;
      ProtectHome = true;
      ProtectHostname = true;
      ProtectKernelLogs = true;
      ProtectKernelModules = true;
      ProtectKernelTunables = true;
      ProtectProc = "invisible";
      ProtectSystem = "strict";
      RestrictAddressFamilies = [
        "AF_UNIX"
        "AF_INET"
        "AF_INET6"
        "AF_NETLINK"
      ];
      RestrictNamespaces = true;
      RestrictRealtime = true;
      RestrictSUIDSGID = true;
      SystemCallArchitectures = "native";
      SystemCallFilter = [
        "@system-service"
        "~@privileged"
      ];
      SystemCallErrorNumber = "EPERM";
    };
  };

  # Bulwark Webmail (JMAP client for Stalwart) on loopback :10012 for cloudflared.
  virtualisation.oci-containers.containers.bulwark = {
    image = "ghcr.io/bulwarkmail/webmail:1.26.2";
    ports = [ "127.0.0.1:10012:3000" ];
    volumes = [ "/var/lib/bulwark:/app/data" ];
    environment = {
      HOSTNAME = "0.0.0.0";
      PORT = "3000";
      APP_NAME = "Bulwark Webmail";
      JMAP_SERVER_URL = "https://jmap.alb1.hu";
      SETTINGS_SYNC_ENABLED = "true";
      TRUSTED_PROXY_DEPTH = "1";
    };
    extraOptions = [
      "--cap-drop=ALL"
      "--security-opt=no-new-privileges"
      "--memory=512m"
      "--memory-swap=1g"
      "--log-driver=journald"
    ];
  };

  # Periodic two-way sync (pushes read/archive/Sent changes from Stalwart JMAP back to Migadu).
  systemd.services.mbsync = {
    description = "Sync Migadu mailboxes with local Stalwart";
    after = [
      "network-online.target"
      "stalwart.service"
    ];
    wants = [ "network-online.target" ];
    unitConfig.ConditionPathExists = "/home/albi/secrets/mbsyncrc";
    serviceConfig = {
      Type = "oneshot";
      User = "mbsync";
      Group = "mbsync";
      StateDirectory = "mbsync";
      StateDirectoryMode = "0700";
      LoadCredential = [ "mbsyncrc:/home/albi/secrets/mbsyncrc" ];
      ExecStart = "${mbsyncRun}/bin/mbsync-run -a";
      NoNewPrivileges = true;
      PrivateTmp = true;
      PrivateDevices = true;
      ProtectSystem = "strict";
      ProtectHome = true;
      UMask = "0077";
    };
  };

  systemd.timers.mbsync = {
    description = "Periodic Migadu <-> Stalwart IMAP sync";
    wantedBy = [ "timers.target" ];
    timerConfig = {
      OnActiveSec = "30s";
      OnUnitActiveSec = "3m";
      Unit = "mbsync.service";
    };
  };

  # Near-instant inbound sync via IMAP IDLE on Migadu -> triggers mbsync-run.
  systemd.services.goimapnotify = {
    description = "IMAP IDLE watcher triggering mbsync";
    after = [
      "network-online.target"
      "stalwart.service"
    ];
    wants = [ "network-online.target" ];
    wantedBy = [ "multi-user.target" ];
    path = [ mbsyncRun ];
    unitConfig.ConditionPathExists = [
      "/home/albi/secrets/goimapnotify.yaml"
      "/home/albi/secrets/mbsyncrc"
    ];
    serviceConfig = {
      Type = "simple";
      User = "mbsync";
      Group = "mbsync";
      StateDirectory = "mbsync";
      StateDirectoryMode = "0700";
      LoadCredential = [
        "config.yaml:/home/albi/secrets/goimapnotify.yaml"
        "mbsyncrc:/home/albi/secrets/mbsyncrc"
      ];
      ExecStart = "${pkgs.goimapnotify}/bin/goimapnotify -conf %d/config.yaml -wait 2";
      Restart = "on-failure";
      RestartSec = "15s";
      NoNewPrivileges = true;
      PrivateTmp = true;
      PrivateDevices = true;
      ProtectSystem = "strict";
      ProtectHome = true;
      UMask = "0077";
    };
  };

  services.restic.backups.redstone.paths = [
    "/var/lib/stalwart/"
    "/var/lib/mbsync/"
    "/var/lib/bulwark/"
  ];
}
