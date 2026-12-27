{
  lib,
  pkgs,
  inputs,
  nixos-unstable,
  config,
  ...
}:
let
  nixos-config = config;
in
{
  imports = [
    ./agents.nix
    ./hypr-extras.nix
    ./launchers.nix
  ];

  hardware.bluetooth.enable = true; # use with bluetuith
  programs.dconf.enable = true; # GNOME settings backend for GTK dark mode / icon theme
  programs.hyprland.enable = true;
  programs.hyprland.withUWSM = true;
  services.displayManager.ly.enable = true;
  programs.java.enable = true;
  programs.kdeconnect.enable = true; # phone link
  programs.seahorse.enable = true; # GNOME encryption key and password manager
  programs.wireshark.enable = true; # network protocol analyzer
  security.polkit.enable = true; # GUI sudo
  security.polkit.enablePkexecWrapper = true; # setuid pkexec wrapper (opt-in since 26.11; needed for gparted)
  services.gnome.gnome-keyring.enable = true; # security credential store
  services.comin.desktop.enable = true; # desktop notifications on comin deploys
  services.gvfs.enable = true; # GNOME virtual file system
  services.printing.enable = true;
  services.upower.enable = true; # required by ags battery widget

  # Explicit portal routing so file pickers, screen sharing, and dark-mode queries always work
  xdg.portal.config.hyprland = {
    default = [
      "hyprland"
      "gtk"
    ];
    "org.freedesktop.impl.portal.Secret" = [ "gnome-keyring" ];
  };

  # Fix `nixos-rebuild switch` restarting the desktop session
  systemd.user.services."wayland-session-bindpid@" = {
    overrideStrategy = "asDropin";
    restartIfChanged = false;
  };

  environment.systemPackages = with pkgs; [
    adw-gtk3
    adwaita-icon-theme
    adwaita-qt
    adwaita-qt6
    brightnessctl # brightnessctl s 50
    libcanberra-gtk3 # used by alacritty to play bell sound
    cliphist # wayland clipboard manager with support for multimedia
    freeze # code screenshots cli
    glib # gsettings
    gparted # disk partitioner
    grim # used by satty & imgopt
    grimblast # hyprland screenshot program
    hicolor-icon-theme
    hyprls
    hyprpaper # wallpaper daemon
    hyprpicker # color picker
    imagemagick # 'convert' command for images
    libnotify # used by apps & scripts to send notifications
    nwg-look # gtk theme config gui
    papirus-icon-theme
    pavucontrol # pipewire/pulseaudio volume control & output selector
    playerctl # media player controller
    rofi # clipboard picker (cliphist-rofi-img.sh)
    slurp # region selector for satty & imgopt
    wl-clipboard # command-line copy/paste utilities for wayland
    dconf-editor
    vscode
  ];

  users.users.albi.packages = with pkgs; [
    alacritty # terminal emulator
    # Workaround: Qt 6.12's QFileIconProvider no longer transitively includes <QFileInfo>
    (albert.overrideAttrs (old: {
      postPatch = (old.postPatch or "") + ''
        sed -i '1i #include <QFileInfo>' src/icon/filetypeicon.cpp
      '';
    })) # app launcher (default on SUPER+R)
    appimage-run
    beeper # all your chats in one app
    bluetuith # bluetooth manager tui
    desktop-file-utils
    file-roller # archive manager
    gnome-disk-utility # disk manager
    headsetcontrol # arctis nova 7 battery check
    kdePackages.kruler # screen ruler
    kdePackages.kolourpaint # ms paint
    loupe # image viewer
    nemo-with-extensions # file manager
    obsidian # notes
    qalculate-qt # calculator
    remmina # remote desktop client
    (
      if config.networking.hostName != "redstone" then
        sioyek # fancy pdf reader
      else
        # HACK: fix Qt OpenGL context creation on Wayland on redstone
        (pkgs.symlinkJoin {
          name = "sioyek-wrapped";
          paths = [ nixos-unstable.sioyek ];
          buildInputs = [ pkgs.makeWrapper ];
          postBuild = ''
            wrapProgram $out/bin/sioyek \
              --set QT_QPA_PLATFORM xcb \
              --prefix LD_LIBRARY_PATH : ${
                lib.makeLibraryPath [
                  pkgs.libGL
                  pkgs.libglvnd
                ]
              }
          '';
        })
    )
    nixos-unstable.thunderbird # email client
    totem # videos
    wezterm # terminal emulator
    wofi-emoji # emoji selector
    inputs.zen-browser.packages."${stdenv.hostPlatform.system}".default
    inputs.helium-browser.packages."${stdenv.hostPlatform.system}".default

    # Interactive GitOps deploy script: pick flake input(s) with gum, update
    # flake.lock in a clean temp clone, open a PR, optionally pre-build & copy
    # closures to target hosts (zero sudo on iron), merge, and trigger comin.
    (pkgs.writeShellScriptBin "deploy" ''
      set -euo pipefail

      git="${pkgs.git}/bin/git"
      gh="${pkgs.gh}/bin/gh"
      gum="${pkgs.gum}/bin/gum"
      jq="${pkgs.jq}/bin/jq"
      nix="${config.nix.package}/bin/nix"
      ssh="${config.programs.ssh.package}/bin/ssh"

      state_dir="''${XDG_STATE_HOME:-$HOME/.local/state}/deploy"
      mkdir -p "$state_dir"
      last_input_file="$state_dir/last-input"
      last_hosts_file="$state_dir/last-hosts"

      tmp="$(mktemp -d -t deploy-infra-XXXXXX)"
      trap 'rm -rf "$tmp"' EXIT

      echo "Cloning albi005/infra (main)..."
      "$git" clone --quiet --depth=1 --branch main https://github.com/albi005/infra.git "$tmp"
      cd "$tmp"

      if [[ $# -gt 0 ]]; then
        inputs=("$@")
      else
        last_input=""
        if [[ -f "$last_input_file" ]]; then
          last_input="$(cat "$last_input_file")"
        fi

        # Put the last-used input first so pressing Enter repeats it immediately,
        # while typing fuzzy-searches all flake inputs.
        mapfile -t available < <("$jq" -r --arg last "$last_input" '
          (.nodes.root.inputs | keys) as $keys |
          if ($last != "" and ($keys | index($last) != null)) then
            [$last] + ($keys | map(select(. != $last)))
          else
            $keys
          end | .[]
        ' flake.lock)

        selected="$("$gum" filter --height=20 \
          --header "Select flake input to update (type to search, Enter to pick)" \
          --placeholder "Search flake inputs..." \
          "''${available[@]}")"
        if [[ -z "$selected" ]]; then
          echo "No input selected."
          exit 0
        fi
        inputs=("$selected")
      fi

      printf '%s\n' "''${inputs[0]}" > "$last_input_file"

      old_lock="$(cat flake.lock)"
      echo "Updating flake input(s): ''${inputs[*]}..."
      "$nix" flake update --flake . "''${inputs[@]}"

      if "$git" diff --quiet flake.lock; then
        echo "Already up to date (flake.lock unchanged)."
        exit 0
      fi

      # Build a concise old -> new rev summary for the PR body.
      summary=""
      for inp in "''${inputs[@]}"; do
        old_rev="$(printf '%s' "$old_lock" | "$jq" -r --arg k "$inp" '.nodes[.nodes.root.inputs[$k]].locked | (.rev // .narHash // "?")' | cut -c1-7)"
        new_rev="$("$jq" -r --arg k "$inp" '.nodes[.nodes.root.inputs[$k]].locked | (.rev // .narHash // "?")' flake.lock | cut -c1-7)"
        if [[ "$old_rev" != "$new_rev" ]]; then
          summary+="- \`$inp\`: \`$old_rev\` -> \`$new_rev\`"$'\n'
        fi
      done
      echo ""
      printf '%s\n' "$summary"

      slug="$(IFS=-; echo "''${inputs[*]}")"
      branch="update/''${slug}-$(date +%Y%m%d-%H%M%S)"
      title="Update ''${inputs[*]}"

      "$git" checkout -q -b "$branch"
      "$git" add flake.lock
      "$git" commit -q -m "$title"
      "$git" push -q -u origin "$branch"

      pr_url="$("$gh" pr create --base main --head "$branch" --title "$title" --body "$(printf 'Updated flake input(s):\n\n%s' "$summary")")"
      pr_num="''${pr_url##*/}"
      echo "Opened PR #$pr_num: $pr_url"

      local_host="$(hostname)"
      host_choices=("iron")
      if [[ "$local_host" != "iron" ]]; then
        host_choices+=("$local_host")
      fi

      default_hosts="iron"
      if [[ -f "$last_hosts_file" ]]; then
        default_hosts="$(paste -sd, "$last_hosts_file")"
      fi

      choose_args=(--no-limit --header "Pre-build & push closure before merging? (Space to toggle, Enter to continue)")
      if [[ -n "$default_hosts" ]]; then
        choose_args+=(--selected="$default_hosts")
      fi

      mapfile -t prebuild_hosts < <("$gum" choose "''${choose_args[@]}" "''${host_choices[@]}" || true)
      if [[ ''${#prebuild_hosts[@]} -gt 0 ]]; then
        printf '%s\n' "''${prebuild_hosts[@]}" > "$last_hosts_file"
      else
        : > "$last_hosts_file"
      fi

      for host in "''${prebuild_hosts[@]}"; do
        echo "Building nixosConfigurations.$host..."
        out="$("$nix" build --no-link --print-out-paths ".#nixosConfigurations.$host.config.system.build.toplevel")"
        if [[ "$host" != "$local_host" ]]; then
          echo "Copying closure to $host..."
          "$nix" copy --to "ssh://albi@$host" --substitute-on-destination "$out"
        fi
      done

      if "$gum" confirm "Merge PR #$pr_num and trigger comin fetch?"; then
        "$gh" pr merge "$pr_num" --squash --delete-branch
        for host in "''${prebuild_hosts[@]}"; do
          if [[ "$host" == "$local_host" ]]; then
            comin fetch || true
          else
            "$ssh" "albi@$host" comin fetch || true
          fi
        done
        echo "Merged PR #$pr_num and triggered comin."
      else
        echo "Left PR #$pr_num open: $pr_url"
      fi
    '')
  ];

  home-manager.users.albi =
    {
      config,
      pkgs,
      ...
    }:
    {
      imports = [
        inputs.ags.homeManagerModules.default
      ];

      # Bar + native Wayland notifications + OSD + Quick/Power popovers (AGS v3 / GTK4 / Gnim TSX)
      programs.ags = {
        enable = true;
        systemd.enable = true;
        extraPackages = with inputs.ags.packages.${pkgs.stdenv.hostPlatform.system}; [
          battery
          mpris
          notifd
          tray
          wireplumber
        ];
      };

      # Keep AGS + Gnim packages linked into ~/.config/ags/node_modules so TypeScript LSP works out of the box
      home.file.".config/ags/node_modules/ags".source = config.programs.ags.finalPackage.jsPackage;
      home.file.".config/ags/node_modules/gnim".source =
        "${config.programs.ags.finalPackage.jsPackage}/node_modules/gnim";

      # Wait for graphical-session.target (UWSM exports WAYLAND_DISPLAY there, avoiding boot race)
      # and use GTK4 Cairo 2D renderer for static shell chrome (avoids Vulkan/GL context overhead).
      systemd.user.services.ags = {
        Unit.After = lib.mkForce [ "graphical-session.target" ];
        Service.Environment = [ "GSK_RENDERER=cairo" ];
      };

      # Hyprland-native polkit authentication agent (replaces lxqt-policykit-agent)
      services.hyprpolkitagent.enable = true;

      # Fast Wayland screenshot annotator (SUPER+SHIFT+A)
      programs.satty = {
        enable = true;
        settings = {
          general = {
            early-exit = true;
            initial-tool = "arrow";
            copy-command = "wl-copy";
            output-filename = "/home/albi/Pictures/Screenshots/annotated-%Y-%m-%d_%H-%M-%S.png";
            corner-roundness = 8;
            save-after-copy = false;
            actions-on-enter = [ "save-to-clipboard" ];
          };
          color-palette = {
            palette = [
              "#f38ba8"
              "#fab387"
              "#f9e2af"
              "#a6e3a1"
              "#89b4fa"
              "#cba6f7"
            ];
          };
        };
      };

      # Upstream dark GTK/Qt themes + crisp SVG icons instead of fragile Stylix CSS overrides
      stylix.targets.gtk.enable = false;
      stylix.targets.qt.enable = false;

      gtk = {
        enable = true;
        theme = {
          name = "adw-gtk3-dark";
          package = pkgs.adw-gtk3;
        };
        iconTheme = {
          name = "Papirus-Dark";
          package = pkgs.papirus-icon-theme;
        };
        gtk3.extraConfig.gtk-application-prefer-dark-theme = true;
        gtk4.theme = null;
        gtk4.extraConfig.gtk-application-prefer-dark-theme = true;
      };

      dconf.settings."org/gnome/desktop/interface" = {
        color-scheme = "prefer-dark";
        gtk-theme = "adw-gtk3-dark";
        icon-theme = "Papirus-Dark";
      };

      qt = {
        enable = true;
        platformTheme.name = "gtk3";
        style.name = "adwaita-dark";
      };

      # Host-specific Hyprland config override (imported in hyprland.lua, empty by default)
      home.file.".config/hypr/host.lua".text = lib.mkDefault "";

      # https://wiki.hypr.land/Configuring/Start/#autocompletions
      home.file.".config/.luarc.json".text = ''
        {
          "workspace": {
            "library": [
              "${nixos-config.programs.hyprland.package}/share/hypr/stubs"
            ]
          }
        }
      '';
    };

  # https://nix-community.github.io/stylix/configuration.html
  stylix.enable = true;
  stylix.base16Scheme = "${pkgs.base16-schemes}/share/themes/catppuccin-mocha.yaml";
  stylix.polarity = "dark";
  # Avoid the stylix gtksourceview overlay, which changes gtksourceview4's
  # output hash and cascades into cache misses (inkscape, catppuccin-cursors)
  stylix.targets.gtksourceview.enable = false;
  stylix.targets.gtk.enable = false;
  stylix.targets.qt.enable = false;
  stylix.fonts = {
    serif = {
      package = pkgs.roboto-serif;
      name = "Roboto Serif";
    };
    sansSerif = {
      package = pkgs.cantarell-fonts;
      name = "Cantarell";
    };
    monospace = {
      package = pkgs.cascadia-code;
      name = "Cascadia Code";
    };
  };
  stylix.cursor = {
    package = pkgs.catppuccin-cursors.mochaLight;
    name = "catppuccin-mocha-light-cursors";
    size = 24;
  };
  stylix.image = config.lib.stylix.pixel "base00";
  home-manager.sharedModules = [
    {
      stylix.targets.hyprpaper.enable = true;
      services.hyprpaper.enable = true;
    }
  ];

  fonts = {
    enableDefaultPackages = true;
    packages = with pkgs; [
      cantarell-fonts # GNOME font
      cascadia-code
      corefonts
      material-symbols
      nerd-fonts.caskaydia-cove
      nerd-fonts.symbols-only
      roboto
      roboto-slab
      vista-fonts # calibri
    ];
  };

  # PipeWire audio
  security.rtkit.enable = true;
  services.pipewire = {
    enable = true;
    alsa.enable = true;
    alsa.support32Bit = true;
    pulse.enable = true;
  };

  # Electron on Wayland + Qt6 inheriting GTK dark mode & Papirus icons
  environment.sessionVariables = {
    NIXOS_OZONE_WL = "1";
    QT_QPA_PLATFORMTHEME = "gtk3";
  };

  services.udev.packages = [ pkgs.headsetcontrol ];

  hardware.i2c.enable = true;
}
