{
  pkgs,
  ...
}:
let
  jbProjects = pkgs.writeScriptBin "jb-projects" ''
    #!${pkgs.python3}/bin/python3
    """List and launch recent JetBrains IDE projects across all installed IDEs."""
    from __future__ import annotations

    import glob
    import json
    import os
    import shutil
    import subprocess
    import sys
    import xml.etree.ElementTree as ET
    from dataclasses import asdict, dataclass

    HOME = os.path.expanduser("~")
    CONFIG_ROOT = os.path.join(HOME, ".config", "JetBrains")
    TOOLBOX_SCRIPTS = os.path.join(HOME, ".local", "share", "JetBrains", "Toolbox", "scripts")

    IDE_MAP: list[tuple[str, str, str, list[str], str]] = [
        # (dir_prefix, product_code, label, candidate_bins, icon_name)
        ("WebStorm", "WS", "WebStorm", ["webstorm"], "webstorm"),
        ("Rider", "RD", "Rider", ["rider"], "rider"),
        ("IntelliJIdea", "IU", "IntelliJ IDEA", ["idea-ultimate", "idea"], "intellij"),
        ("IdeaIC", "IC", "IntelliJ IDEA CE", ["idea-community", "idea"], "intellij"),
        ("PyCharmCE", "PC", "PyCharm CE", ["pycharm-community", "pycharm"], "pycharm"),
        ("PyCharm", "PY", "PyCharm", ["pycharm-professional", "pycharm"], "pycharm"),
        ("CLion", "CL", "CLion", ["clion"], "clion"),
        ("GoLand", "GO", "GoLand", ["goland"], "goland"),
        ("RustRover", "RR", "RustRover", ["rust-rover", "rustrover"], "rustrover"),
        ("DataGrip", "DG", "DataGrip", ["datagrip"], "datagrip"),
        ("PhpStorm", "PS", "PhpStorm", ["phpstorm"], "phpstorm"),
        ("AndroidStudio", "AI", "Android Studio", ["android-studio"], "android-studio"),
    ]


    @dataclass
    class ProjectEntry:
        name: str
        ide: str
        binary: str
        icon: str
        path: str
        display_path: str
        timestamp: int

        @property
        def token(self) -> str:
            return f"{self.binary}|{self.path}"


    def resolve_ide(dir_name: str, prod_code: str) -> tuple[str, str, str]:
        for prefix, code, label, bins, icon in IDE_MAP:
            if (prod_code and prod_code == code) or dir_name.startswith(prefix):
                for b in bins:
                    found = shutil.which(b)
                    if found:
                        return label, b, icon
                    tb = os.path.join(TOOLBOX_SCRIPTS, b)
                    if os.path.isfile(tb) and os.access(tb, os.X_OK):
                        return label, tb, icon
                return label, bins[0], icon
        return dir_name, dir_name.lower(), "application-x-executable"


    def shorten_home(path: str) -> str:
        if path == HOME:
            return "~"
        if path.startswith(HOME + os.sep):
            return "~" + path[len(HOME) :]
        return path


    def scan_projects(include_missing: bool = False) -> list[ProjectEntry]:
        if not os.path.isdir(CONFIG_ROOT):
            return []

        by_key: dict[tuple[str, str], ProjectEntry] = {}
        patterns = [
            os.path.join(CONFIG_ROOT, "*", "options", "recentProjects.xml"),
            os.path.join(CONFIG_ROOT, "*", "options", "recentSolutions.xml"),
        ]

        for pattern in patterns:
            for xml_path in sorted(glob.glob(pattern)):
                dir_name = os.path.basename(os.path.dirname(os.path.dirname(xml_path)))
                try:
                    root = ET.parse(xml_path).getroot()
                except Exception:
                    continue

                for entry in root.findall(".//option[@name='additionalInfo']/map/entry"):
                    raw_path = entry.attrib.get("key", "")
                    if not raw_path:
                        continue
                    proj_path = raw_path.replace("$USER_HOME$", HOME)
                    if not include_missing and not os.path.exists(proj_path):
                        continue

                    meta = entry.find(".//RecentProjectMetaInfo")
                    prod_code = ""
                    ts = 0
                    if meta is not None:
                        for opt in meta.findall("option"):
                            opt_name = opt.attrib.get("name", "")
                            opt_val = opt.attrib.get("value", "")
                            if opt_name == "productionCode":
                                prod_code = opt_val
                            elif opt_name in ("activationTimestamp", "projectOpenTimestamp"):
                                try:
                                    ts = max(ts, int(opt_val))
                                except ValueError:
                                    pass

                    ide_label, ide_bin, icon = resolve_ide(dir_name, prod_code)
                    name = os.path.basename(proj_path.rstrip(os.sep)) or proj_path
                    key = (ide_label, proj_path)
                    prev = by_key.get(key)
                    if prev is None or ts > prev.timestamp:
                        by_key[key] = ProjectEntry(
                            name=name,
                            ide=ide_label,
                            binary=ide_bin,
                            icon=icon,
                            path=proj_path,
                            display_path=shorten_home(proj_path),
                            timestamp=ts,
                        )

        return sorted(by_key.values(), key=lambda e: (-e.timestamp, e.name.lower()))


    def open_token(token: str) -> int:
        if "|" not in token:
            print(f"jb-projects: invalid token: {token}", file=sys.stderr)
            return 1
        ide_bin, proj_path = token.split("|", 1)
        resolved = shutil.which(ide_bin) or (ide_bin if os.path.isfile(ide_bin) else None)
        if not resolved:
            subprocess.run(
                ["${pkgs.libnotify}/bin/notify-send", "-a", "JetBrains", "IDE not found", f"Could not find '{ide_bin}' in PATH"],
                check=False,
            )
            return 1
        subprocess.Popen(
            [resolved, proj_path],
            stdin=subprocess.DEVNULL,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            start_new_session=True,
        )
        return 0


    def main(argv: list[str]) -> int:
        cmd = argv[0] if argv else "list"
        if cmd == "list":
            include_missing = "--all" in argv[1:]
            for item in scan_projects(include_missing=include_missing):
                print(f"{item.name}\t{item.ide}\t{item.display_path}\t{item.icon}\t{item.token}")
            return 0
        if cmd == "json":
            include_missing = "--all" in argv[1:]
            print(json.dumps([asdict(e) | {"token": e.token} for e in scan_projects(include_missing=include_missing)]))
            return 0
        if cmd == "open":
            if len(argv) < 2:
                print("Usage: jb-projects open <binary|path>", file=sys.stderr)
                return 2
            return open_token(argv[1])
        print("Usage: jb-projects [list|json|open <token>]", file=sys.stderr)
        return 2


    if __name__ == "__main__":
        raise SystemExit(main(sys.argv[1:]))
  '';

  tryLauncher = pkgs.writeShellScriptBin "try-launcher" ''
    set -euo pipefail

    VICINAE="${pkgs.vicinae}/bin/vicinae"
    WALKER="${pkgs.walker}/bin/walker"
    ELEPHANT="${pkgs.elephant}/bin/elephant"
    FUZZEL="${pkgs.fuzzel}/bin/fuzzel"
    CLIPHIST="${pkgs.cliphist}/bin/cliphist"
    WL_COPY="${pkgs.wl-clipboard}/bin/wl-copy"
    BEMOJI="${pkgs.bemoji}/bin/bemoji"
    JB="${jbProjects}/bin/jb-projects"

    ensure_vicinae() {
      if "$VICINAE" ping >/dev/null 2>&1; then
        return 0
      fi
      systemctl --user start vicinae.service >/dev/null 2>&1 || {
        nohup "$VICINAE" server >/dev/null 2>&1 &
      }
      for _ in $(seq 1 30); do
        if "$VICINAE" ping >/dev/null 2>&1; then
          return 0
        fi
        sleep 0.1
      done
      echo "try-launcher: vicinae server did not become ready" >&2
      return 1
    }

    ensure_elephant() {
      local sock="''${XDG_RUNTIME_DIR:-/tmp}/elephant/elephant.sock"
      if [[ -S "$sock" ]] && (pgrep -x elephant >/dev/null 2>&1 || pgrep -x .elephant-wrapp >/dev/null 2>&1); then
        return 0
      fi
      nohup "$ELEPHANT" >/dev/null 2>&1 &
      for _ in $(seq 1 30); do
        [[ -S "$sock" ]] && return 0
        sleep 0.1
      done
    }

    ensure_walker() {
      ensure_elephant
      if pgrep -f "walker.*--gapplication-service" >/dev/null 2>&1; then
        return 0
      fi
      nohup "$WALKER" --gapplication-service >/dev/null 2>&1 &
      sleep 0.8
    }

    run_fuzzel_jb() {
      mapfile -t lines < <("$JB" list)
      if [[ ''${#lines[@]} -eq 0 ]]; then
        notify-send -a "JetBrains" "No recent JetBrains projects found"
        exit 0
      fi
      declare -A tokens=()
      for line in "''${lines[@]}"; do
        IFS=$'\t' read -r name ide path _icon tok <<<"$line"
        tokens["$name  [$ide]  $path"]="$tok"
      done
      choice="$(
        for line in "''${lines[@]}"; do
          IFS=$'\t' read -r name ide path icon _tok <<<"$line"
          printf '%s  [%s]  %s\0icon\x1f%s\n' "$name" "$ide" "$path" "$icon"
        done | "$FUZZEL" --dmenu --prompt="jb > " || true
      )"
      if [[ -n "$choice" && -n "''${tokens[$choice]:-}" ]]; then
        "$JB" open "''${tokens[$choice]}"
      fi
    }

    run_vicinae_jb() {
      ensure_vicinae
      mapfile -t lines < <("$JB" list)
      if [[ ''${#lines[@]} -eq 0 ]]; then
        notify-send -a "JetBrains" "No recent JetBrains projects found"
        exit 0
      fi
      declare -A tokens=()
      menu=""
      for line in "''${lines[@]}"; do
        IFS=$'\t' read -r name ide path _icon tok <<<"$line"
        label="$name  [$ide]  $path"
        tokens["$label"]="$tok"
        menu+="$label"$'\n'
      done
      choice="$(printf '%s' "$menu" | "$VICINAE" dmenu -p "JetBrains Projects..." || true)"
      if [[ -n "$choice" && -n "''${tokens[$choice]:-}" ]]; then
        "$JB" open "''${tokens[$choice]}"
      fi
    }

    run_fuzzel_clip() {
      sel="$("$CLIPHIST" list | "$FUZZEL" --dmenu --prompt="clip > " || true)"
      if [[ -n "$sel" ]]; then
        printf '%s' "$sel" | "$CLIPHIST" decode | "$WL_COPY"
      fi
    }

    run_fuzzel_power() {
      choice="$(printf 'Lock\nSuspend\nReboot\nPower Off\n' | "$FUZZEL" --dmenu --lines=4 --width=24 --prompt="power > " || true)"
      case "$choice" in
        Lock) pidof hyprlock || hyprlock ;;
        Suspend) systemctl suspend ;;
        Reboot) systemctl reboot ;;
        "Power Off") systemctl poweroff ;;
      esac
    }

    usage() {
      cat <<'EOF'
    Usage: try-launcher <command>

    Contained launcher try-out setups (Albert remains your default on SUPER+R):
      vicinae        Start Vicinae daemon on demand and toggle launcher
      vicinae-jb     Open JetBrains recent projects directly in Vicinae dmenu
      walker         Start Elephant daemon on demand and open Walker (type "jb " for JetBrains)
      walker-jb      Open JetBrains recent projects directly in Walker
      fuzzel         Open Fuzzel app launcher (zero background daemon)
      fuzzel-jb      Open JetBrains recent projects in Fuzzel
      fuzzel-clip    Open cliphist clipboard picker in Fuzzel
      fuzzel-emoji   Open emoji picker (bemoji) in Fuzzel
      fuzzel-power   Open power menu in Fuzzel
      stop           Stop trial daemons (vicinae, elephant, walker)
      status         Show running launcher status
    EOF
    }

    case "''${1:-status}" in
      vicinae)
        ensure_vicinae
        exec "$VICINAE" toggle
        ;;
      vicinae-jb)
        run_vicinae_jb
        ;;
      walker)
        ensure_walker
        exec "$WALKER"
        ;;
      walker-jb)
        ensure_walker
        exec "$WALKER" -m menus:jb -p "JetBrains Projects..."
        ;;
      fuzzel)
        exec "$FUZZEL"
        ;;
      fuzzel-jb)
        run_fuzzel_jb
        ;;
      fuzzel-clip)
        run_fuzzel_clip
        ;;
      fuzzel-emoji)
        BEMOJI_PICKER_CMD="$FUZZEL --dmenu --prompt='emoji > '" exec "$BEMOJI" -t
        ;;
      fuzzel-power)
        run_fuzzel_power
        ;;
      stop)
        systemctl --user stop vicinae.service 2>/dev/null || true
        pkill -x vicinae 2>/dev/null || true
        pkill -x elephant 2>/dev/null || pkill -x .elephant-wrapp 2>/dev/null || true
        pkill -x walker 2>/dev/null || pkill -x .walker-wrapped 2>/dev/null || true
        echo "Stopped trial launcher daemons."
        ;;
      status)
        echo "Default launcher (SUPER+R): Albert ($(pgrep -x albert >/dev/null && echo running || echo stopped))"
        echo "Trial daemons:"
        echo "  vicinae:  $(if "$VICINAE" ping >/dev/null 2>&1; then echo running; else echo stopped; fi)"
        echo "  elephant: $(if pgrep -x elephant >/dev/null 2>&1 || pgrep -x .elephant-wrapp >/dev/null 2>&1; then echo running; else echo stopped; fi)"
        echo "  fuzzel:   stateless (on-demand)"
        echo ""
        echo "JetBrains projects indexed: $("$JB" list | wc -l)"
        echo "Run 'try-launcher help' for all commands."
        ;;
      -h|--help|help)
        usage
        ;;
      *)
        echo "try-launcher: unknown command '$1'" >&2
        usage >&2
        exit 1
        ;;
    esac
  '';
in
{
  users.users.albi.packages = [
    jbProjects
    tryLauncher
    pkgs.bemoji
    pkgs.wtype
  ];

  home-manager.users.albi = {
    # -----------------------------------------------------------------------
    # 1. Vicinae (Raycast-style C++/Qt launcher; dormant until `try-launcher vicinae`)
    # -----------------------------------------------------------------------
    stylix.targets.vicinae.enable = false;
    programs.vicinae = {
      enable = true;
      mutableSettings = true;
      systemd = {
        enable = true;
        autoStart = false;
      };
      settings = {
        telemetry.system_info = false;
        tray.enabled = false;
        close_on_focus_loss = true;
        pop_to_root_on_close = true;
        font = {
          rendering = "native";
          normal.family = "Cantarell";
        };
        theme = {
          dark = {
            name = "catppuccin-mocha";
            icon_theme = "Papirus-Dark";
          };
          light = {
            name = "catppuccin-mocha";
            icon_theme = "Papirus-Dark";
          };
        };
        launcher_window = {
          rounding = 12;
          layer_shell = {
            enabled = true;
            keyboard_interactivity = "on_demand";
            layer = "top";
          };
        };
      };
    };

    xdg.dataFile."vicinae/scripts/jb.sh" = {
      executable = true;
      text = ''
        #!/usr/bin/env bash
        # @vicinae.schemaVersion 1
        # @vicinae.title JetBrains Projects
        # @vicinae.mode silent
        # @vicinae.packageName JetBrains
        # @vicinae.icon webstorm
        # @vicinae.keywords ["jb", "jetbrains", "webstorm", "rider", "ide", "project"]

        exec ${tryLauncher}/bin/try-launcher vicinae-jb
      '';
    };

    # -----------------------------------------------------------------------
    # 2. Walker + Elephant (GTK4 Wayland launcher; dormant until `try-launcher walker`)
    # -----------------------------------------------------------------------
    home.packages = [ pkgs.elephant ];

    services.walker = {
      enable = true;
      systemd.enable = false;
      enableElephantIntegration = false;
      settings = {
        close_when_open = true;
        force_keyboard_focus = true;
        providers = {
          default = [
            "desktopapplications"
            "calc"
            "websearch"
          ];
          empty = [ "desktopapplications" ];
          max_results = 40;
          prefixes = [
            {
              prefix = "jb ";
              provider = "menus:jb";
            }
            {
              prefix = "=";
              provider = "calc";
            }
            {
              prefix = ".";
              provider = "symbols";
            }
            {
              prefix = ":";
              provider = "clipboard";
            }
            {
              prefix = ">";
              provider = "runner";
            }
            {
              prefix = "/";
              provider = "files";
            }
            {
              prefix = "?";
              provider = "websearch";
            }
            {
              prefix = ";";
              provider = "providerlist";
            }
          ];
        };
      };
      theme = {
        name = "catppuccin-mocha";
        style = ''
          @define-color base #1e1e2e;
          @define-color mantle #181825;
          @define-color surface0 #313244;
          @define-color surface1 #45475a;
          @define-color overlay0 #6c7086;
          @define-color subtext0 #a6adc8;
          @define-color text #cdd6f4;
          @define-color blue #89b4fa;

          * {
            font-family: "Cantarell", sans-serif;
          }

          window .box-wrapper {
            background-color: rgba(24, 24, 37, 0.96);
            border: 1px solid @surface1;
            border-radius: 12px;
            padding: 12px;
            color: @text;
          }

          .input {
            background-color: @base;
            border: 1px solid @surface0;
            border-radius: 8px;
            padding: 8px 12px;
            color: @text;
            font-size: 15px;
          }

          .input:focus {
            border-color: @blue;
          }

          .item-box {
            border-radius: 8px;
            padding: 7px 10px;
          }

          child:selected .item-box {
            background-color: @surface0;
            color: @text;
          }

          .item-text {
            font-size: 13px;
            font-weight: 600;
            color: @text;
          }

          .item-subtext {
            font-size: 11px;
            color: @subtext0;
          }
        '';
      };
    };

    xdg.configFile."elephant/menus/jb.lua".text = ''
      Name = "jb"
      NamePretty = "JetBrains Projects"
      Icon = "webstorm"
      Cache = false
      Action = "${jbProjects}/bin/jb-projects open %VALUE%"
      HideFromProviderlist = false
      Description = "Open recent JetBrains IDE projects"
      SearchName = true

      function GetEntries()
        local entries = {}
        local handle = io.popen("${jbProjects}/bin/jb-projects list")
        if handle then
          for line in handle:lines() do
            local name, ide, path, icon, token = line:match("([^\t]+)\t([^\t]+)\t([^\t]+)\t([^\t]+)\t(.+)")
            if name and token then
              table.insert(entries, {
                Text = name,
                Subtext = ide .. " — " .. path,
                Value = token,
                Icon = icon,
              })
            end
          end
          handle:close()
        end
        return entries
      end
    '';

    # -----------------------------------------------------------------------
    # 3. Fuzzel (Stateless native Wayland launcher + dmenu pickers)
    # -----------------------------------------------------------------------
    stylix.targets.fuzzel.enable = false;
    programs.fuzzel = {
      enable = true;
      settings = {
        main = {
          font = "Cantarell:size=11.5";
          icon-theme = "Papirus-Dark";
          icons-enabled = true;
          terminal = "alacritty -e";
          prompt = "❯ ";
          width = 50;
          lines = 12;
          horizontal-pad = 16;
          vertical-pad = 12;
          inner-pad = 8;
          layer = "overlay";
        };
        colors = {
          background = "181825f5";
          text = "cdd6f4ff";
          prompt = "89b4faff";
          placeholder = "6c7086ff";
          input = "cdd6f4ff";
          match = "89b4faff";
          selection = "313244ff";
          selection-text = "cdd6f4ff";
          selection-match = "89b4faff";
          counter = "6c7086ff";
          border = "45475aff";
        };
        border = {
          width = 1;
          radius = 12;
        };
      };
    };
  };
}
