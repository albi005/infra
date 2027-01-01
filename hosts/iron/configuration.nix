{
  pkgs,
  ...
}:
{
  imports = [
    ./hardware-configuration.nix
    ./alb1.nix
    # ./commute-runner.nix
    ./metrics.nix
    ./receptesch.nix
    ./stalwart.nix
    ../../modules/base.nix
    ../../modules/icss.nix
    ../../modules/cloudflared.nix
    ../../modules/server-only.nix
  ];

  networking.hostName = "iron";

  boot.loader.systemd-boot.enable = false;

  services.alloy.enable = true;

  services.vaultwarden = {
    enable = false;
    backupDir = "/var/backup/vaultwarden";
    config = {
      DOMAIN = "https://p.alb1.hu";
      SIGNUPS_ALLOWED = true;
      ROCKET_ADDRESS = "127.0.0.1";
      ROCKET_PORT = 10003;
    };
  };

  systemd.services.wakapi = {
    # https://github.com/muety/wakapi/blob/master/etc/wakapi.service
    description = "Wakapi";
    after = [ "network.target" ];
    wantedBy = [ "default.target" ];
    serviceConfig = {
      ExecStart = "${pkgs.wakapi}/bin/wakapi";
      WorkingDirectory = "/var/lib/wakapi";
      StateDirectory = "wakapi";
      StateDirectoryMode = "0700";
      User = "wakapi";
      Group = "wakapi";

      PrivateTmp = "true";
      PrivateUsers = "true";
      NoNewPrivileges = "true";
      ProtectSystem = "full";
      ProtectHome = "true";
      ProtectKernelTunables = "true";
      ProtectKernelModules = "true";
      ProtectKernelLogs = "true";
      ProtectControlGroups = "true";
      PrivateDevices = "true";
      CapabilityBoundingSet = "CAP_NET_BIND_SERVICE";
      ProtectClock = "true";
      RestrictSUIDSGID = "true";
      ProtectHostname = "true";
      ProtectProc = "invisible";
    };
  };
  users.users.wakapi = {
    group = "wakapi";
    isSystemUser = true;
  };
  users.groups.wakapi = { };

  virtualisation = {
    docker = {
      enable = true;
      autoPrune.enable = true;
    };
    oci-containers = {
      backend = "docker";
      containers = {
        # Matter.js server, drop-in replacement for the EOL python-matter-server.
        # It migrates the old /var/lib/matter-server data on first start.
        matter-server = {
          image = "ghcr.io/matter-js/matterjs-server:stable@sha256:9eb98c839d0b4b07f9230b96ad52de570f7f2a7c286c5992b4c04b6b26c08a3f";
          volumes = [
            "/var/lib/matter-server:/data"
            "/run/dbus:/run/dbus:ro"
          ];
          environment = {
            STORAGE_PATH = "/data";
            PRIMARY_INTERFACE = "enp3s0";
            LISTEN_ADDRESS = "127.0.0.1";
            LOG_LEVEL = "info";
            # Must match the fabric in the old python-matter-server chip.json
            # (the native module used vendorId 4939 = 0x134b). The default
            # 0xfff1 makes the new server create a fresh fabric instead of
            # migrating the existing one.
            VENDOR_ID = "4939";
            FABRIC_ID = "1";
          };
          extraOptions = [
            "--network=host"
            "--security-opt=apparmor=unconfined"
          ];
        };

        menza = {
          image = "menza";
          volumes = [ "/home/albi/www/Menza:/data" ];
          environment = {
            DOTNET_gcServer = "0";
            ConnectionStrings__Database = "Data Source=/data/menza.db";
            Firebase__ServiceAccount = "/data/service-account.json";
          };
          environmentFiles = [ "/home/albi/secrets/menza.env" ];
          ports = [ "127.0.0.1:10002:8080" ];
          extraOptions = [
            "--security-opt=no-new-privileges"
            "--memory=512m"
            "--memory-swap=1g"
          ];
        };
        dishelps = {
          image = "dishelps";
          volumes = [ "/home/albi/www/DisHelps:/data" ];
          environment = {
            DOTNET_gcServer = "0";
            ConnectionStrings__Database = "Data Source=/data/dishelps.db";
          };
          ports = [ "127.0.0.1:10005:8080" ];
          extraOptions = [
            "--security-opt=no-new-privileges"
            "--memory=512m"
            "--memory-swap=1g"
          ];
        };
        keletikuria = {
          image = "keletikuria";
          volumes = [ "/home/albi/www/KeletiKuria:/data" ];
          environment = {
            DOTNET_gcServer = "0";
            ConnectionStrings__Database = "Data Source=/data/keletikuria.db";
          };
          environmentFiles = [ "/home/albi/secrets/keletikuria.env" ];
          ports = [ "127.0.0.1:10006:8080" ];
          extraOptions = [
            "--security-opt=no-new-privileges"
            "--memory=512m"
            "--memory-swap=1g"
          ];
        };
        redlib = {
          image = "quay.io/redlib/redlib:latest@sha256:37f624d87ce6cdd90d945af3688fdf0c195a0251d3b5ba62047792e8be2390df";
          user = "65534:65534";
          # recommended by gemini
          extraOptions = [
            "--read-only"
            "--tmpfs=/tmp"
            "--cap-drop=ALL"
            "--security-opt=no-new-privileges"
            "--memory=512m"
          ];
          environment = {
            REDLIB_ROBOTS_DISABLE_INDEXING = "on";
            REDLIB_DEFAULT_COMMENT_SORT = "top";
            REDLIB_DEFAULT_DISABLE_VISIT_REDDIT_CONFIRMATION = "on";
            REDLIB_DEFAULT_FIXED_NAVBAR = "off";
            REDLIB_DEFAULT_FRONT_PAGE = "all";
            REDLIB_DEFAULT_POST_SORT = "top";
            REDLIB_DEFAULT_SHOW_NSFW = "on";
            REDLIB_DEFAULT_USE_HLS = "on";
          };
          ports = [ "127.0.0.1:5069:8080" ];
        };
        startsch = {
          image = "startsch";
          extraOptions = [
            "--cap-drop=ALL"
            "--security-opt=no-new-privileges"
            "--memory=1g"
            "--memory-swap=1g"
            "--log-driver=journald"
          ];
          ports = [ "127.0.0.1:10007:8080" ];
          environmentFiles = [ "/home/albi/secrets/startsch.env" ];
          user = "2001:2001";
          environment = {
            DOTNET_gcServer = "0"; # use RAM optimized Desktop GC
            ConnectionStrings__Postgres = "Host=/run/postgresql; Username=startsch; Database=startsch";
            ASPNETCORE_ENVIRONMENT = "Development";
          };
          volumes = [ "/run/postgresql/.s.PGSQL.5432:/run/postgresql/.s.PGSQL.5432" ];
        };
      };
    };
  };

  users.users.startsch = {
    group = "startsch";
    uid = 2001;
    isSystemUser = true;
  };
  users.groups.startsch.gid = 2001;

  services = {
    postgresql = {
      enable = true;
      ensureDatabases = [
        "startsch"
      ];
      ensureUsers = [
        {
          name = "startsch";
          ensureDBOwnership = true;
        }
      ];
      package = pkgs.postgresql_17_jit;
    };
    postgresqlBackup = {
      enable = true;
      backupAll = true;
      compression = "none"; # restic compresses & deduplicates plain SQL better than gzip
      startAt = "*-*-* 23:45:00";
    };
    restic = {
      server = {
        enable = true;
        appendOnly = true;
        extraFlags = [ "--no-auth" ];
        listenAddress = "100.69.0.2:31415";
      };
      backups = {
        redstone = {
          backupPrepareCommand = ''
            #!${pkgs.bash}/bin/bash
            set -euo pipefail
            umask 077

            rm -rf /var/lib/backup
            install -d -m 700 -o root -g root /var/lib/backup
            cd /var/lib/backup

            backup_sqlite() {
              local src="$1" dest="$2"
              install -d -m 700 "$(dirname "$dest")"
              ${pkgs.sqlite}/bin/sqlite3 -cmd ".timeout 30000" "$src" ".backup '$dest'"
            }

            backup_sqlite /home/albi/www/DisHelps/dishelps.db dishelps/dishelps.db
            backup_sqlite /home/albi/www/KeletiKuria/keletikuria.db keletikuria/keletikuria.db
            backup_sqlite /home/albi/www/Menza/menza.db menza/menza.db
            cp -p /home/albi/www/Menza/service-account.json menza/
            backup_sqlite /var/lib/wakapi/wakapi_db.db wakapi/wakapi_db.db
            cp -p /var/lib/wakapi/config.yml wakapi/

            if [ -f /home/albi/www/sus2/pings.db ]; then
              backup_sqlite /home/albi/www/sus2/pings.db sus2/pings.db
            fi
            if [ -f /var/lib/hass/home-assistant_v2.db ]; then
              backup_sqlite /var/lib/hass/home-assistant_v2.db hass/home-assistant_v2.db
            fi
            # /var/lib/matter-server is a symlink to private/matter-server; dereference it
            if [ -d /var/lib/matter-server ]; then
              cp -aL /var/lib/matter-server matter-server
            fi

            if [ -f /var/lib/grafana/data/grafana.db ]; then
              backup_sqlite /var/lib/grafana/data/grafana.db grafana/grafana.db
            fi
            if [ -f /var/lib/grafana/secret_key ]; then
              install -d -m 700 grafana
              cp -p /var/lib/grafana/secret_key grafana/secret_key
            fi

            if ${pkgs.curl}/bin/curl -sf http://127.0.0.1:8428/ping >/dev/null 2>&1; then
              ${pkgs.curl}/bin/curl -sf -X POST http://127.0.0.1:8428/snapshot/delete_all >/dev/null || true
              vm_snap=$(${pkgs.curl}/bin/curl -sf -X POST http://127.0.0.1:8428/snapshot/create | ${pkgs.jq}/bin/jq -r '.snapshot')
              if [ -n "$vm_snap" ] && [ "$vm_snap" != "null" ] && [ -d "/var/lib/victoriametrics/snapshots/$vm_snap" ]; then
                cp -al "/var/lib/victoriametrics/snapshots/$vm_snap" victoriametrics
              fi
            fi
          '';
          backupCleanupCommand = ''
            #!${pkgs.bash}/bin/bash
            set -euo pipefail
            rm -rf /var/lib/backup
            ${pkgs.curl}/bin/curl -sf -X POST http://127.0.0.1:8428/snapshot/delete_all >/dev/null 2>&1 || true
          '';

          paths = [
            "/home/albi/secrets/"
            "/home/albi/icss/"
            "/var/backup/postgresql/"
            "/var/lib/backup/"
            "/var/lib/hass/"
            "/var/lib/otbr/"
          ];
          exclude = [
            "/var/backup/postgresql/*.prev.sql"
            "/var/backup/postgresql/*.in-progress.sql"
            "/var/lib/hass/home-assistant_v2.db*"
            "/var/lib/hass/home-assistant.log*"
            "/var/lib/hass/deps"
            "/var/lib/hass/tts"
            "/var/lib/hass/__pycache__"
          ];
          repository = "rest:http://redstone:31415/iron";
          passwordFile = "/home/albi/secrets/restic.key";
          initialize = true;
          runCheck = true;
          checkOpts = [
            "--no-lock"
            "--with-cache"
          ];
        };
      };
    };

    nginx = {
      enable = true;
      virtualHosts =
        let
          listen = [
            {
              addr = "100.69.0.2";
              port = 80;
              ssl = false;
            }
          ];
        in
        {
          "waka.alb1.hu" = {
            locations."/".proxyPass = "http://127.0.0.1:10010";
            locations."/".proxyWebsockets = true;
            inherit listen;
          };
          "r.alb1.hu" = {
            locations."/".proxyPass = "http://127.0.0.1:5069";
            locations."/".proxyWebsockets = true;
            inherit listen;
          };
          "home.alb1.hu" = {
            locations."/".proxyPass = "http://127.0.0.1:8123";
            locations."/".proxyWebsockets = true;
            inherit listen;
          };
        };
    };
  };

  services.tailscale = {
    useRoutingFeatures = "server";
    extraSetFlags = [
      "--advertise-exit-node"
      "--advertise-routes=192.168.1.0/24"
    ];
  };

  hardware.bluetooth.enable = true;
  # https://github.com/sweenu/nixfiles/blob/eff799274616b1c9679cf6cb73f4640617b5a0b3/profiles/core/base.nix#L92-L119
  services = {
    avahi = {
      # The native OTBR module used to pull this in via mkDefault; without it
      # avahi disappears when OTBR moves to a container, breaking mDNS/zeroconf
      # discovery for HA and the Thread border router.
      enable = true;
      nssmdns4 = true;
      settings.publish = {
        disable-publishing = false;
        publish-addresses = true;
        publish-domain = true;
        disable-user-service-publishing = false;
      };
    };
    # OTBR stays native. The official container's OpenThread mDNS stack
    # registers _meshcop._udp internally but does not advertise it on the
    # infra interface, so HA's Thread integration cannot discover the border
    # router. The native module publishes via avahi and works.
    openthread-border-router = {
      enable = true;
      backboneInterfaces = [ "enp3s0" ];
      logLevel = "notice";
      rest.listenAddress = "::";
      web = {
        enable = true;
        listenAddress = "::";
      };
      radio = {
        device = "/dev/serial/by-id/usb-Nabu_Casa_ZBT-2_1CDBD45F096C-if00";
        baudRate = 460800;
        flowControl = false;
      };
    };
  };

  boot.kernelModules = [ "tun" ];

  # The matter.js container runs as UID 1000; the old native module used a
  # DynamicUser, so fix ownership of the migrated data on boot.
  systemd.tmpfiles.rules = [
    "d /var/lib/otbr 0750 root root -"
    "d /var/lib/matter-server 0750 1000 1000 -"
    "Z /var/lib/matter-server 0750 1000 1000 -"
  ];

  # Keep HA from starting before its Matter/OTBR backends.
  systemd.services."docker-matter-server".before = [ "home-assistant.service" ];

  # The matter.js image runs as UID 1000. tmpfiles only runs at boot, so make
  # sure the bind-mounted data is owned correctly before every container start.
  systemd.services."docker-matter-server".serviceConfig.ExecStartPre = [
    "${pkgs.coreutils}/bin/chown -R 1000:1000 /var/lib/matter-server"
  ];

  # The native OTBR's SRP server defaults to unicast and picks the deprecated
  # on-mesh address, so Thread devices don't re-register their _matter._tcp
  # services after an agent restart and the Matter server can't resolve them.
  # Anycast uses the preferred OMR address. otbr-agent has no option for this,
  # so set it once the agent's CLI socket is up.
  systemd.services.otbr-srp-anycast = {
    description = "Set OTBR SRP server address mode to anycast";
    after = [ "otbr-agent.service" ];
    requires = [ "otbr-agent.service" ];
    wantedBy = [ "multi-user.target" ];
    serviceConfig = {
      Type = "oneshot";
      RemainAfterExit = true;
      ExecStart = pkgs.writeShellScript "otbr-srp-anycast" ''
        for _ in $(seq 1 60); do
          ${pkgs.openthread-border-router}/bin/ot-ctl srp server disable >/dev/null 2>&1 && break
          sleep 1
        done
        ${pkgs.openthread-border-router}/bin/ot-ctl srp server addrmode anycast || true
        ${pkgs.openthread-border-router}/bin/ot-ctl srp server enable || true
      '';
    };
  };

  networking.firewall.interfaces."docker0" = {
    allowedTCPPorts = [
      4317
      4318
    ];
  };

  # https://github.com/sweenu/nixfiles/blob/eff799274616b1c9679cf6cb73f4640617b5a0b3/hosts/najdorf/hass.nix#L18-L21
  networking.firewall.extraCommands =
    let
      # https://github.com/sweenu/nixfiles/blob/eff799274616b1c9679cf6cb73f4640617b5a0b3/lib.nix#L4-L6
      openTCPPortForLAN =
        port: "iptables -A nixos-fw -p tcp -s 192.168.1.0/24 --dport ${toString port} -j nixos-fw-accept";
    in
    ''
      # Thread
      ${openTCPPortForLAN 8081}
      ${openTCPPortForLAN 8082}
      # MQTT
      ${openTCPPortForLAN 1883}
    '';

  # https://wiki.nixos.org/wiki/Home_Assistant
  # https://github.com/NixOS/nixpkgs/blob/master/pkgs/servers/home-assistant/component-packages.nix
  services = {
    home-assistant = {
      enable = true;
      extraComponents = [
        # "apple_tv" # looks for it for some reason
        "androidtv_remote"
        "cast"
        "co2signal"
        "default_config"
        "epic_games_store" # idk
        "esphome"
        "ffmpeg"
        "google"
        "google_translate" # TTS fallback for wyoming-piper
        "homekit"
        "ibeacon"
        "improv_ble"
        "ipp"
        "isal" # fast compression
        "matter"
        "mcp_server" # so that LLMs can mess around with HA
        "met"
        # "meteo_france"
        "mobile_app"
        "mqtt"
        # "music_assistant"
        # "open_router"
        "otbr"
        # "overkiz" # needed for somfy
        "reolink"
        "shelly"
        # "somfy"
        # "spotify"
        "switchbot" # idk came up after pairing androidtv
        "thread"
        "upnp"
        # "wyoming"
        "xiaomi_ble"
        "xiaomi_miio"
      ];
      customComponents = with pkgs; [
        # bbox
        # dawarich-ha
        home-assistant-custom-components.adaptive_lighting
        home-assistant-custom-components.xiaomi_miot
        home-assistant-custom-components.home_connect_alt
        # extended_openai_conversation
        # openai-whisper-cloud
        (callPackage ../../pkgs/aquarea.nix { })
        (callPackage ../../pkgs/idokep.nix {
          inherit (home-assistant.python3Packages) aiohttp beautifulsoup4 requests;
        })
      ];
      config = {
        homeassistant = {
          name = "Home";
          # latitude = "!secret latitude";
          # longitude = "!secret longitude";
          # elevation = "!secret elevation";
          unit_system = "metric";
          temperature_unit = "C";
          external_url = "http://home.alb1.hu";
          internal_url = "http://home.alb1.hu";
        };
        http = {
          use_x_forwarded_for = true;
          trusted_proxies = [
            "127.0.0.1"
            # serverIP
            "::1"
            # serverIPv6
          ];
        };

        # Default config except `backup`, `cloud`, `go2rtc`
        assist_pipeline = { };
        bluetooth = { };
        config = { };
        conversation = { };
        dhcp = { };
        energy = { };
        history = { };
        homeassistant_alerts = { };
        image_upload = { };
        logbook = { };
        media_source = { };
        mobile_app = { };
        my = { };
        ssdp = { };
        stream = { };
        sun = { };
        usage_prediction = { };
        usb = { };
        webhook = { };
        zeroconf = { };

        # https://wiki.nixos.org/wiki/Home_Assistant#Automations,_Scenes,_and_Scripts_from_the_UI
        # Wire up config created using HA UI:
        "automation ui" = "!include automations.yaml";
        "scene ui" = "!include scenes.yaml";
        "script ui" = "!include scripts.yaml";
        # Declarative config if needed:
        "automation nixos" = [
          # YAML automations go here
        ];
      };
      configWritable = true;
      extraPackages =
        python3Packages: with python3Packages; [
          paho-mqtt # install python package, needed by MQTT
        ];
      # openFirewall = true;
    };
  };

  services.mosquitto = {
    enable = true;
    listeners = [
      {
        port = 1883;
        settings.allow_anonymous = false;
        users = {
          homeassistant = {
            password = "homeassistant-password";
            acl = [ "readwrite #" ];
          };
          heishamon = {
            password = "heishamon-password";
            acl = [ "readwrite #" ];
          };
        };
      }
    ];
  };
}
