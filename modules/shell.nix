{
  lib,
  pkgs,
  inputs,
  ...
}:
let
  system = pkgs.stdenv.hostPlatform.system;
  astalPkgs = inputs.astal.packages.${system};

  gnimTarball = pkgs.fetchurl {
    url = "https://registry.npmjs.org/gnim/-/gnim-1.9.1.tgz";
    hash = "sha256-+4r76WGcM/gLxHc8/xahWoH7LHy560q203FgS+V7QJk=";
  };

  astalLibs = [
    astalPkgs.io
    astalPkgs.astal4
    astalPkgs.battery
    astalPkgs.mpris
    astalPkgs.notifd
    astalPkgs.tray
    astalPkgs.wireplumber
  ];

  # Collect .gir directories from Astal + GTK4 + GLib for `bun run types`
  girDepsOf = pkg: [ (pkg.dev or pkg) ] ++ (map girDepsOf (pkg.propagatedBuildInputs or [ ]));

  girDirs = pkgs.symlinkJoin {
    name = "desktop-shell-girs";
    paths = lib.flatten (
      map girDepsOf (
        astalLibs
        ++ [
          pkgs.gtk4
          pkgs.glib
          pkgs.gobject-introspection
        ]
      )
    );
  };

  # Pure Nix build of the shell bundle + compiled stylesheet (zero local checkout needed)
  shellAssets = pkgs.stdenvNoCC.mkDerivation {
    pname = "desktop-shell-assets";
    version = "0.1.0";
    src = lib.cleanSourceWith {
      src = ../shell;
      filter =
        path: _type:
        let
          base = baseNameOf (toString path);
        in
        base != "node_modules" && base != "@girs" && base != "dist";
    };

    nativeBuildInputs = [
      pkgs.esbuild
      pkgs.dart-sass
    ];

    buildPhase = ''
      mkdir -p node_modules/gnim
      tar -xzf ${gnimTarball} --strip-components=1 -C node_modules/gnim

      sass --no-source-map src/style.scss style.css
      esbuild src/app.tsx \
        --bundle \
        --format=esm \
        --platform=neutral \
        --main-fields=module,main \
        --tsconfig=tsconfig.json \
        "--external:gi://*" \
        --external:system \
        --external:console \
        --external:gettext \
        --outfile=bundle.js
    '';

    installPhase = ''
      install -Dm644 bundle.js $out/share/desktop-shell/bundle.js
      install -Dm644 style.css $out/share/desktop-shell/style.css
    '';
  };

  # Wrapped GJS runtime with Astal typelibs, gtk4-layer-shell preload, and Cairo renderer.
  # Used by both the production `desktop-shell` binary and `bun dev` / `bun run types`.
  desktopShellGjs = pkgs.stdenvNoCC.mkDerivation {
    pname = "desktop-shell-gjs";
    version = "0.1.0";
    dontUnpack = true;

    nativeBuildInputs = [
      pkgs.wrapGAppsHook3
      pkgs.gobject-introspection
    ];

    buildInputs = astalLibs ++ [
      pkgs.glib
      pkgs.gtk4
      pkgs.gtk4-layer-shell
    ];

    installPhase = ''
      mkdir -p $out/bin
      cat > $out/bin/desktop-shell-gjs <<'EOF'
      #!${pkgs.bash}/bin/bash
      if [[ "''${1:-}" == "--gir-dirs" ]]; then
        printf '%s\n' "${girDirs}/share/gir-1.0"
        exit 0
      fi
      export LD_PRELOAD="${pkgs.gtk4-layer-shell}/lib/libgtk4-layer-shell.so''${LD_PRELOAD:+:$LD_PRELOAD}"
      export GSK_RENDERER="''${GSK_RENDERER:-cairo}"
      exec ${pkgs.gjs}/bin/gjs "$@"
      EOF
      chmod +x $out/bin/desktop-shell-gjs
    '';
  };

  desktopShell = pkgs.writeShellScriptBin "desktop-shell" ''
    export SHELL_CSS="${shellAssets}/share/desktop-shell/style.css"
    exec ${desktopShellGjs}/bin/desktop-shell-gjs -m "${shellAssets}/share/desktop-shell/bundle.js" "$@"
  '';

  desktopShellCtl = pkgs.writeShellScriptBin "desktop-shell-ctl" ''
    set -euo pipefail
    sock="''${XDG_RUNTIME_DIR:-/run/user/$(id -u)}/desktop-shell.sock"
    if [[ ! -S "$sock" ]]; then
      echo "desktop-shell-ctl: shell socket not found at $sock" >&2
      exit 1
    fi
    printf '%s\n' "$*" | ${pkgs.socat}/bin/socat -T 2 - "UNIX-CONNECT:$sock"
  '';
in
{
  home-manager.users.albi = {
    home.packages = [
      desktopShell
      desktopShellCtl
      desktopShellGjs
      pkgs.dart-sass
    ];

    systemd.user.services.desktop-shell = {
      Unit = {
        Description = "Desktop shell (Astal + GTK4 + Gnim)";
        PartOf = [ "graphical-session.target" ];
        After = [ "graphical-session.target" ];
      };

      Service = {
        ExecStart = "${desktopShell}/bin/desktop-shell";
        Restart = "on-failure";
        RestartSec = 1;
      };

      Install = {
        WantedBy = [ "graphical-session.target" ];
      };
    };
  };
}
