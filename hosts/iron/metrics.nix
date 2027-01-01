# Long-term Home Assistant time-series storage (VictoriaMetrics) and dashboards (Grafana).
# Tailscale-only endpoints via nginx on 100.69.0.2:80:
#   grafana.alb1.hu -> http://127.0.0.1:3000
#   vm.alb1.hu      -> http://127.0.0.1:8428 (built-in vmui at /vmui)
{
  pkgs,
  ...
}:
let
  tailscaleListen = [
    {
      addr = "100.69.0.2";
      port = 80;
      ssl = false;
    }
  ];

  grafanaInitSecretKey = pkgs.writeShellScript "grafana-init-secret-key" ''
    set -euo pipefail
    if [ ! -f /var/lib/grafana/secret_key ]; then
      umask 077
      ${pkgs.openssl}/bin/openssl rand -hex 32 > /var/lib/grafana/secret_key
    fi
  '';
in
{
  services.victoriametrics = {
    enable = true;
    listenAddress = "127.0.0.1:8428";
    # Upstream default is only 1 month.
    retentionPeriod = "10y";
    extraOptions = [
      # Keep memory bounded on iron's 3.7 GiB RAM.
      "-memory.allowedPercent=15"
      "-search.maxQueryDuration=30s"
      # HA pushes only on state change (and pre-backfill LTS is hourly); set a staleness
      # floor so steady sensors don't fragment into gaps in Explore/vmui.
      "-search.minStalenessInterval=2h"
    ];
  };

  systemd.services.victoriametrics.serviceConfig.MemoryMax = "512M";

  services.grafana = {
    enable = true;
    settings = {
      server = {
        http_addr = "127.0.0.1";
        http_port = 3000;
        domain = "grafana.alb1.hu";
        root_url = "http://grafana.alb1.hu/";
      };
      security = {
        # Generated on first start inside /var/lib/grafana (readable under ProtectHome = true).
        secret_key = "$__file{/var/lib/grafana/secret_key}";
        disable_initial_admin_creation = true;
      };
      # Tailscale-only single-user instance: anonymous Admin avoids login friction.
      "auth.anonymous" = {
        enabled = true;
        org_role = "Admin";
      };
      auth = {
        disable_login_form = true;
      };
      analytics = {
        reporting_enabled = false;
        check_for_updates = false;
        check_for_plugin_updates = false;
      };
      users = {
        allow_sign_up = false;
        default_theme = "system";
      };
      database = {
        wal = true;
      };
    };

    provision = {
      enable = true;
      datasources.settings.datasources = [
        {
          name = "VictoriaMetrics";
          uid = "victoriametrics";
          type = "prometheus";
          access = "proxy";
          url = "http://127.0.0.1:8428";
          isDefault = true;
          editable = true;
          jsonData = {
            prometheusType = "Prometheus";
            httpMethod = "POST";
            timeInterval = "10s";
          };
        }
      ];
    };
  };

  systemd.services.grafana = {
    after = [ "victoriametrics.service" ];
    serviceConfig = {
      ExecStartPre = [ "${grafanaInitSecretKey}" ];
      MemoryMax = "512M";
    };
  };

  # Push every Home Assistant state change to VictoriaMetrics via InfluxDB v1 line protocol.
  # In HA 2026.11+, the connection itself is added once in the UI:
  #   Settings -> Devices & Services -> Add Integration -> InfluxDB -> InfluxDB v1
  #   URL: http://127.0.0.1:8428 | Verify SSL: off | Database: homeassistant
  # Filtering, tags, and measurement naming remain declarative here.
  services.home-assistant = {
    extraComponents = [ "influxdb" ];
    config.influxdb = {
      max_retries = 3;
      # Produces clean Prometheus-friendly metric names like `sensor__temperature_value`
      # with `domain`, `entity_id`, `friendly_name`, and `unit_of_measurement` labels.
      measurement_attr = "domain__device_class";
      tags_attributes = [
        "friendly_name"
        "unit_of_measurement"
      ];
      ignore_attributes = [
        "attribution"
        "editable"
        "entity_picture"
        "icon"
        "max"
        "max_temp"
        "min"
        "min_temp"
        "options"
        "restored"
        "state_class"
        "step"
        "supported_features"
        "target_temp_step"
      ];
      include = {
        domains = [
          "sensor"
          "binary_sensor"
          "climate"
          "number"
          "switch"
          "water_heater"
          "light"
          "cover"
          "fan"
        ];
      };
      exclude = {
        entity_globs = [
          "sensor.date*"
          "sensor.time*"
          "sensor.sun_*"
          "sensor.*_uptime"
          "sensor.*_last_seen"
          "sensor.*_last_boot"
        ];
      };
    };
  };

  systemd.services.home-assistant.after = [ "victoriametrics.service" ];

  services.nginx.virtualHosts = {
    "grafana.alb1.hu" = {
      locations."/" = {
        proxyPass = "http://127.0.0.1:3000";
        proxyWebsockets = true;
      };
      listen = tailscaleListen;
    };
    "vm.alb1.hu" = {
      locations."/".proxyPass = "http://127.0.0.1:8428";
      listen = tailscaleListen;
    };
  };
}
