{
  lib,
  pkgs,
  config,
  ...
}:
let
  isLaptop = config.networking.hostName == "water";

  hyprctl = "${config.programs.hyprland.package}/bin/hyprctl";
  dpmsOn = ''${hyprctl} dispatch "hl.dsp.dpms{ action = 'enable' }"'';
  dpmsOff = ''${hyprctl} dispatch "hl.dsp.dpms{ action = 'disable' }"'';
  hyprlockBin = "${pkgs.hyprlock}/bin/hyprlock";
  pidof = "${pkgs.procps}/bin/pidof";
  loginctl = "${pkgs.systemd}/bin/loginctl";
  systemctl = "${pkgs.systemd}/bin/systemctl";
  brightnessctl = "${pkgs.brightnessctl}/bin/brightnessctl";
  notifySend = "${pkgs.libnotify}/bin/notify-send";
  hyprlockDate = pkgs.writeShellScript "hyprlock-date" ''
    days=(hétfő kedd szerda csütörtök péntek szombat vasárnap)
    printf '%s, %s\n' "$(${pkgs.coreutils}/bin/date '+%Y. %m. %d.')" "''${days[$(($(${pkgs.coreutils}/bin/date +%u) - 1))]}"
  '';

  imgopt = pkgs.stdenvNoCC.mkDerivation {
    pname = "imgopt";
    version = "0.1.0";
    dontUnpack = true;

    nativeBuildInputs = [
      pkgs.wrapGAppsHook3
      pkgs.gobject-introspection
    ];

    buildInputs = [
      pkgs.gtk3
      pkgs.gdk-pixbuf
      pkgs.librsvg
      (pkgs.python3.withPackages (ps: [
        ps.pillow
        ps.pygobject3
        ps.pycairo
      ]))
    ];

    installPhase = ''
      install -Dm755 ${./imgopt.py} $out/bin/imgopt
    '';

    preFixup = ''
      gappsWrapperArgs+=(
        --prefix PATH : ${
          lib.makeBinPath [
            pkgs.wl-clipboard
            pkgs.libnotify
            pkgs.grim
            pkgs.slurp
          ]
        }
      )
    '';
  };

  nightlight = pkgs.writeShellScriptBin "nightlight" ''
    set -euo pipefail

    HYPRCTL="${hyprctl}"
    SYSTEMCTL="${systemctl}"
    NOTIFY="${notifySend}"
    STATE_FILE="''${XDG_RUNTIME_DIR:-/tmp}/nightlight.state"
    LAST_TEMP_FILE="''${XDG_RUNTIME_DIR:-/tmp}/nightlight.last"
    DEFAULT_TEMP=3800

    notify() {
      "$NOTIFY" -a nightlight -i weather-clear-night \
        -h string:x-canonical-private-synchronous:nightlight \
        -t 1800 \
        "Night Light" "$1" 2>/dev/null || true
    }

    ensure_daemon() {
      if "$HYPRCTL" hyprsunset temperature >/dev/null 2>&1; then
        return 0
      fi
      "$SYSTEMCTL" --user start hyprsunset.service >/dev/null 2>&1 || true
      for _ in 1 2 3 4 5 6 7 8 9 10; do
        if "$HYPRCTL" hyprsunset temperature >/dev/null 2>&1; then
          return 0
        fi
        sleep 0.1
      done
      echo "nightlight: hyprsunset daemon is not reachable" >&2
      notify "hyprsunset is not running"
      exit 1
    }

    current_state() {
      if [[ -f "$STATE_FILE" ]]; then
        cat "$STATE_FILE"
        return
      fi
      local out prof
      out="$("$HYPRCTL" hyprsunset temperature 2>/dev/null | tr -dc '0-9' || true)"
      prof="$("$HYPRCTL" hyprsunset profile 2>/dev/null || true)"
      if [[ "$out" == "6000" ]] && grep -q "Identity: true" <<<"$prof"; then
        echo "off"
      elif [[ -n "$out" && "$out" -lt 6000 ]]; then
        echo "$out"
      else
        echo "off"
      fi
    }

    set_off() {
      ensure_daemon
      "$HYPRCTL" hyprsunset identity >/dev/null
      echo "off" > "$STATE_FILE"
      notify "Off (daylight)"
    }

    set_temp() {
      local temp="$1"
      if ! [[ "$temp" =~ ^[0-9]+$ ]] || (( temp < 1000 || temp > 10000 )); then
        echo "nightlight: temperature must be between 1000 and 10000K" >&2
        exit 1
      fi
      if (( temp >= 6500 )); then
        set_off
        return
      fi
      ensure_daemon
      "$HYPRCTL" hyprsunset temperature "$temp" >/dev/null
      echo "$temp" > "$STATE_FILE"
      echo "$temp" > "$LAST_TEMP_FILE"
      notify "''${temp}K"
    }

    usage() {
      cat <<'EOF'
    Usage: nightlight [toggle|cycle|warmer|cooler|set <K>|off|status]
      toggle    Toggle between off (identity) and last warm temperature (default 3800K)
      cycle     Cycle Off -> 4800K -> 3800K -> 2800K -> Off
      warmer    Decrease color temperature by 300K (min 2000K)
      cooler    Increase color temperature by 300K (off at >=6500K)
      set <K>   Set explicit temperature in Kelvin (1000..10000)
      off       Disable blue-light filter (identity matrix)
      status    Print current state
    EOF
    }

    cmd="''${1:-toggle}"
    case "$cmd" in
      toggle)
        cur="$(current_state)"
        if [[ "$cur" == "off" ]]; then
          target="$DEFAULT_TEMP"
          if [[ -f "$LAST_TEMP_FILE" ]]; then
            target="$(cat "$LAST_TEMP_FILE")"
          fi
          set_temp "$target"
        else
          set_off
        fi
        ;;
      cycle)
        cur="$(current_state)"
        case "$cur" in
          off) set_temp 4800 ;;
          4800) set_temp 3800 ;;
          3800) set_temp 2800 ;;
          *) set_off ;;
        esac
        ;;
      warmer)
        cur="$(current_state)"
        if [[ "$cur" == "off" ]]; then
          set_temp 4800
        else
          next=$(( cur - 300 ))
          (( next < 2000 )) && next=2000
          set_temp "$next"
        fi
        ;;
      cooler)
        cur="$(current_state)"
        if [[ "$cur" == "off" ]]; then
          notify "Already off (daylight)"
        else
          set_temp $(( cur + 300 ))
        fi
        ;;
      set)
        if [[ $# -lt 2 ]]; then
          echo "nightlight: missing temperature argument" >&2
          exit 1
        fi
        set_temp "$2"
        ;;
      off)
        set_off
        ;;
      status)
        cur="$(current_state)"
        if [[ "$cur" == "off" ]]; then
          echo "off"
        else
          echo "''${cur}K"
        fi
        ;;
      -h|--help|help)
        usage
        ;;
      *)
        echo "nightlight: unknown command '$cmd'" >&2
        usage >&2
        exit 1
        ;;
    esac
  '';
in
{
  # PAM service is required for hyprlock to authenticate user passwords on NixOS.
  security.pam.services.hyprlock = { };

  users.users.albi.packages = [
    imgopt
    nightlight
  ];

  home-manager.users.albi =
    { config, ... }:
    let
      c = config.lib.stylix.colors;
    in
    {
      # Use a blurred live screenshot instead of the 1x1 pixel stylix wallpaper,
      # while still inheriting Stylix Catppuccin Mocha colors for background & input-field.
      stylix.targets.hyprlock.image.enable = false;

      programs.hyprlock = {
        enable = true;
        settings = {
          general = {
            hide_cursor = true;
            ignore_empty_input = true;
          };

          animations = {
            enabled = true;
            bezier = "easeOut, 0.22, 1, 0.36, 1";
            animation = [
              "fadeIn, 1, 2, easeOut"
              "fadeOut, 1, 2, easeOut"
              "inputFieldDots, 1, 1.5, easeOut"
            ];
          };

          background = {
            monitor = "";
            path = "screenshot";
            blur_passes = 3;
            blur_size = 6;
            brightness = 0.72;
            vibrancy = 0.15;
          };

          input-field = {
            monitor = "";
            size = "260, 44";
            outline_thickness = 2;
            dots_size = 0.28;
            dots_spacing = 0.25;
            dots_center = true;
            rounding = 10;
            fade_on_empty = true;
            placeholder_text = "<i>Password...</i>";
            fail_text = "<i>$FAIL ($ATTEMPTS)</i>";
            position = "0, -110";
            halign = "center";
            valign = "center";
          };

          label = [
            {
              monitor = "";
              text = "$TIME";
              color = "rgb(${c.base05})";
              font_size = 72;
              font_family = "Cascadia Code Bold";
              position = "0, 110";
              halign = "center";
              valign = "center";
            }
            {
              monitor = "";
              text = "cmd[update:60000] ${hyprlockDate}";
              color = "rgb(${c.base04})";
              font_size = 16;
              font_family = "Cantarell";
              position = "0, 35";
              halign = "center";
              valign = "center";
            }
            {
              monitor = "";
              text = "$LAYOUT";
              color = "rgb(${c.base03})";
              font_size = 12;
              font_family = "Cascadia Code";
              position = "0, -165";
              halign = "center";
              valign = "center";
            }
          ];
        };
      };

      services.hypridle = {
        enable = true;
        settings = {
          general = {
            lock_cmd = "${pidof} hyprlock || ${hyprlockBin}";
            before_sleep_cmd = "${loginctl} lock-session";
            after_sleep_cmd = dpmsOn;
            ignore_dbus_inhibit = false;
            ignore_systemd_inhibit = false;
          };

          listener =
            if isLaptop then
              [
                {
                  timeout = 180;
                  on-timeout = "${brightnessctl} -s set 20%";
                  on-resume = "${brightnessctl} -r";
                }
                {
                  timeout = 300;
                  on-timeout = "${loginctl} lock-session";
                }
                {
                  timeout = 360;
                  on-timeout = dpmsOff;
                  on-resume = "${dpmsOn} && ${brightnessctl} -r";
                }
                {
                  timeout = 900;
                  on-timeout = "${systemctl} suspend";
                }
              ]
            else
              [
                # Desktops (redstone / netherite) lock and power off displays only;
                # never auto-suspend so Jellyfin, restic, builders, and T3 Code stay up.
                {
                  timeout = 600;
                  on-timeout = "${loginctl} lock-session";
                }
                {
                  timeout = 900;
                  on-timeout = dpmsOff;
                  on-resume = dpmsOn;
                }
              ];
        };
      };

      services.hyprsunset = {
        enable = true;
        settings = {
          max-gamma = 150;
          profile = [
            {
              time = "7:00";
              identity = true;
            }
            {
              time = "20:30";
              temperature = 4500;
            }
            {
              time = "22:30";
              temperature = 3500;
            }
          ];
        };
      };
    };
}
