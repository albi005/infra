# NixOS service for Receptesch (Bun + TanStack Start + Drizzle)
# Public endpoint exposed via cloudflared:
#   receptesch.alb1.hu -> http://127.0.0.1:10013
{
  pkgs,
  inputs,
  ...
}:
let
  receptesch = inputs.receptesch.packages.${pkgs.stdenv.hostPlatform.system}.default;
in
{
  services.postgresql = {
    ensureDatabases = [ "receptesch" ];
    ensureUsers = [
      {
        name = "receptesch";
        ensureDBOwnership = true;
      }
    ];
  };

  users.users.receptesch = {
    group = "receptesch";
    home = "/var/lib/receptesch";
    isSystemUser = true;
  };
  users.groups.receptesch = { };

  systemd.tmpfiles.rules = [
    "d /var/lib/receptesch 0750 receptesch receptesch -"
    "d /var/lib/receptesch/uploads 0750 receptesch receptesch -"
  ];

  systemd.services.receptesch = {
    description = "Receptesch recipe book";
    after = [
      "local-fs.target"
      "network-online.target"
      "postgresql.service"
    ];
    wants = [ "network-online.target" ];
    requires = [ "postgresql.service" ];
    wantedBy = [ "multi-user.target" ];

    environment = {
      NODE_ENV = "production";
      HOST = "127.0.0.1";
      PORT = "10013";
      PGHOST = "/run/postgresql";
      PGDATABASE = "receptesch";
      PGUSER = "receptesch";
      RECEPTESCH_BASEURL = "https://receptesch.alb1.hu";
      RECEPTESCH_UPLOAD_DIR = "/var/lib/receptesch/uploads";
      RECEPTESCH_COOKIE_SECURE = "true";
      TZ = "Europe/Budapest";
    };

    serviceConfig = {
      ExecStartPre = "${receptesch}/bin/receptesch-migrate";
      ExecStart = "${receptesch}/bin/receptesch";
      EnvironmentFile = "/home/albi/secrets/receptesch.env";
      User = "receptesch";
      Group = "receptesch";
      StateDirectory = "receptesch";
      StateDirectoryMode = "0750";
      ReadWritePaths = [
        "/var/lib/receptesch"
        "/run/postgresql"
      ];
      Restart = "on-failure";
      RestartSec = "5s";
      MemoryMax = "512M";
      NoNewPrivileges = true;
      PrivateTmp = true;
      PrivateDevices = true;
      ProtectSystem = "strict";
      ProtectHome = true;
      ProtectKernelTunables = true;
      ProtectKernelModules = true;
      ProtectKernelLogs = true;
      ProtectControlGroups = true;
      RestrictSUIDSGID = true;
    };
  };

  services.restic.backups.redstone.paths = [
    "/var/lib/receptesch/"
  ];
}
