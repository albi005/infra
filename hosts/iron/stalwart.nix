# Stalwart JMAP server + two-way Migadu IMAP sync on iron.
# Public JMAP is exposed via cloudflared (`jmap.alb1.hu -> http://127.0.0.1:10011`);
# no public mail ports (25/465/587/993) are opened on iron.
{
  lib,
  pkgs,
  ...
}:
let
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

  services.stalwart = {
    enable = true;
    stateVersion = "26.11";
    openFirewall = false;

    credentials = {
      admin_password = "/home/albi/secrets/stalwart-admin-password";
    };

    settings = {
      server = {
        hostname = "jmap.alb1.hu";

        listener = {
          http = {
            bind = [ "127.0.0.1:10011" ];
            protocol = "http";
            tls.enable = false;
          };

          # Loopback-only IMAP for local mbsync <-> Migadu two-way sync.
          imap = {
            bind = [ "127.0.0.1:1143" ];
            protocol = "imap";
            tls.enable = false;
          };
        };
      };

      http = {
        # Stalwart expression; advertises HTTPS URLs in /.well-known/jmap behind cloudflared.
        url = "'https://jmap.alb1.hu'";
        use-x-forwarded = true;
        # Allow cross-origin JMAP requests from Bulwark Webmail on a separate hostname.
        permissive-cors = true;
      };

      imap.auth.allow-plain-text = true;

      # Metadata, FTS, lookups, and internal directory in local PostgreSQL (peer auth over Unix socket);
      # immutable message blobs on disk so nightly pg_dumpall stays small and restic deduplicates blobs.
      store = {
        db = lib.mkForce {
          type = "postgresql";
          host = "/run/postgresql";
          port = 5432;
          database = "stalwart";
          user = "stalwart";
          tls.enable = false;
        };
        blobs = {
          type = "fs";
          path = "/var/lib/stalwart/blobs";
          depth = 2;
        };
      };
      storage.blob = "blobs";

      authentication.fallback-admin = {
        user = "admin";
        secret = "%{file:/run/credentials/stalwart.service/admin_password}%";
      };

      # Keep Nix-managed keys local (read-only) so Stalwart never tries to rewrite
      # /nix/store/...-stalwart.toml; domains, accounts, and Migadu SMTP relay routes
      # are edited in WebAdmin and persisted in PostgreSQL.
      config.local-keys = [
        "store.*"
        "directory.*"
        "tracer.*"
        "!server.blocked-ip.*"
        "!server.allowed-ip.*"
        "server.*"
        "certificate.*"
        "config.local-keys.*"
        "authentication.fallback-admin.*"
        "cluster.*"
        "storage.*"
        "resolver.*"
        "spam-filter.*"
        "webadmin.*"
        "http.url"
        "http.use-x-forwarded"
        "http.permissive-cors"
        "imap.auth.allow-plain-text"
      ];
    };
  };

  systemd.services.stalwart = {
    after = [ "postgresql.service" ];
    requires = [ "postgresql.service" ];
    unitConfig.ConditionPathExists = [
      "/home/albi/secrets/stalwart-admin-password"
    ];
    serviceConfig.ReadWritePaths = [
      "/run/postgresql"
    ];
  };

  users.users.mbsync = {
    group = "mbsync";
    home = "/var/lib/mbsync";
    isSystemUser = true;
  };
  users.groups.mbsync = { };

  systemd.tmpfiles.rules = [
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

  # Bulwark Webmail (JMAP client for Stalwart) on loopback :10012 for cloudflared.
  virtualisation.oci-containers.containers.bulwark = {
    image = "ghcr.io/bulwarkmail/webmail:1.25.1";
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
    "/var/lib/stalwart/blobs/"
    "/var/lib/mbsync/"
    "/var/lib/bulwark/"
  ];
}
