{
  lib,
  pkgs,
  nixos-unstable,
  astalPkgs,
}:
let
  bun = nixos-unstable.bun;

  astalLibs = [
    astalPkgs.io
    astalPkgs.battery
    astalPkgs.mpris
    astalPkgs.notifd
    astalPkgs.tray
    astalPkgs.wireplumber
  ];

  # Recursively collect packages + propagatedBuildInputs so both .gir/.typelib and .so libs match
  collectInputs =
    pkg:
    [
      pkg
      (pkg.dev or pkg)
      (pkg.lib or pkg)
    ]
    ++ (map collectInputs (pkg.propagatedBuildInputs or [ ]));

  girPackages = lib.unique (
    lib.flatten (
      map collectInputs (
        astalLibs
        ++ [
          pkgs.gtk4
          pkgs.gtk4-layer-shell
          pkgs.glib
          pkgs.gobject-introspection
        ]
      )
    )
  );

  # Combined prefix with share/gir-1.0 AND lib/girepository-1.0 for @gtkx/codegen
  girSysroot = pkgs.symlinkJoin {
    name = "desktop-shell-gir-sysroot";
    paths = girPackages;
  };

  runtimeLibPath = lib.makeLibraryPath girPackages;

  schemaDataDirs = lib.concatMapStringsSep ":" pkgs.glib.getSchemaDataDirPath [
    pkgs.gsettings-desktop-schemas
    pkgs.gtk4
    astalPkgs.notifd
    pkgs.pipewire
  ];

  # Fixed-output derivation caching node_modules from package.json + bun.lock.
  # Rebuilds only when package.json or bun.lock changes.
  shellNodeModules = pkgs.stdenvNoCC.mkDerivation {
    pname = "desktop-shell-node-modules";
    version = "0.1.0";
    dontUnpack = true;

    nativeBuildInputs = [
      bun
      pkgs.cacert
    ];

    outputHashAlgo = "sha256";
    outputHashMode = "recursive";
    outputHash = "sha256-uvRQN3jZIEFf1lYKeskTt5Rc7OcwRr57nmrnp5q8Dwo=";

    buildPhase = ''
      export HOME="$TMPDIR"
      export BUN_INSTALL_CACHE_DIR="$TMPDIR/bun-cache"
      export SSL_CERT_FILE="${pkgs.cacert}/etc/ssl/certs/ca-bundle.crt"
      cp -L ${../package.json} package.json
      cp -L ${../bun.lock} bun.lock
      chmod u+w package.json bun.lock
      bun install --frozen-lockfile --ignore-scripts --no-progress --backend=copyfile
    '';

    installPhase = ''
      mkdir -p $out/node_modules
      cp -R node_modules/. $out/node_modules/
    '';
  };

  # Pure offline Nix build of @gtkx/gi (GTK4 + Gtk4LayerShell + all 5 Astal namespaces).
  # Rebuilds only when nixpkgs GTK4/Astal or @gtkx/codegen changes.
  gtkxGi = pkgs.stdenvNoCC.mkDerivation {
    pname = "desktop-shell-gtkx-gi";
    version = "0.1.0";
    dontUnpack = true;

    nativeBuildInputs = [
      pkgs.nodejs
      pkgs.util-linux
    ];

    buildPhase = ''
      mkdir -p work/scripts
      ln -s ${shellNodeModules}/node_modules work/node_modules
      cp ${../package.json} work/package.json
      cp ${./scripts/gen-gi.mjs} work/scripts/gen-gi.mjs
      cd work
      node scripts/gen-gi.mjs --gir-dir "${girSysroot}/share/gir-1.0" --out-dir "$out"
    '';

    dontInstall = true;
  };

  # Pure Nix-built production desktop shell (zero local checkout needed)
  desktopShell = pkgs.stdenvNoCC.mkDerivation {
    pname = "desktop-shell";
    version = "0.2.0";

    src = lib.cleanSourceWith {
      src = ./.;
      filter =
        path: _type:
        let
          base = baseNameOf (toString path);
        in
        base != "node_modules" && base != ".gtkx" && base != "dist" && base != "default.nix";
    };

    nativeBuildInputs = [
      pkgs.dart-sass
      pkgs.wrapGAppsHook4
    ];

    buildInputs = astalLibs ++ [
      pkgs.glib
      pkgs.gtk4
      pkgs.gtk4-layer-shell
    ];

    buildPhase = ''
      sass --no-source-map src/style.scss style.css
    '';

    installPhase = ''
      app="$out/share/desktop-shell"
      mkdir -p "$app/shell" "$out/bin"
      cp -R src "$app/shell/"
      cp ${../package.json} "$app/package.json"
      cp ${../tsconfig.json} "$app/tsconfig.json"
      install -Dm644 style.css "$app/style.css"

      # Populate node_modules with @gtkx/gi copied in-place so ESM resolves `@gtkx/runtime`
      # to the exact same single instance as src/.
      mkdir -p "$app/node_modules/@gtkx"
      for entry in ${shellNodeModules}/node_modules/*; do
        name="$(basename "$entry")"
        if [[ "$name" == "@gtkx" ]]; then
          for sub in "$entry"/*; do
            ln -s "$sub" "$app/node_modules/@gtkx/$(basename "$sub")"
          done
        else
          ln -s "$entry" "$app/node_modules/$name"
        fi
      done
      cp -R "${gtkxGi}" "$app/node_modules/@gtkx/gi"

      cat > "$out/bin/desktop-shell" <<EOF
      #!${pkgs.bash}/bin/bash
      export _SHELL_ORIG_LD_LIBRARY_PATH="''${LD_LIBRARY_PATH:-}"
      export LD_LIBRARY_PATH="${runtimeLibPath}''${LD_LIBRARY_PATH:+:\$LD_LIBRARY_PATH}"
      export LD_PRELOAD="${pkgs.gtk4-layer-shell}/lib/libgtk4-layer-shell.so''${LD_PRELOAD:+:\$LD_PRELOAD}"
      export GSK_RENDERER="''${GSK_RENDERER:-cairo}"
      export SHELL_CSS="$app/style.css"
      exec ${bun}/bin/bun --tsconfig-override "$app/tsconfig.json" "$app/shell/src/shell.ts" "\$@"
      EOF
      chmod +x "$out/bin/desktop-shell"
    '';
  };

  desktopShellCtl = pkgs.writeShellScriptBin "desktop-shell-ctl" ''
    set -euo pipefail
    sock="''${XDG_RUNTIME_DIR:-/run/user/$(id -u)}/desktop-shell.sock"
    if [[ ! -S "$sock" ]]; then
      echo "desktop-shell-ctl: shell socket not found at $sock" >&2
      exit 1
    fi
    printf '%s\n' "$*" | ${pkgs.socat}/bin/socat -T 2 - "UNIX-CONNECT:$sock"
  '';

  devShell = pkgs.mkShell {
    name = "desktop-shell-dev";
    packages = [
      bun
      pkgs.dart-sass
      pkgs.nodejs
    ];

    SHELL_LD_LIBRARY_PATH = runtimeLibPath;
    SHELL_LD_PRELOAD = "${pkgs.gtk4-layer-shell}/lib/libgtk4-layer-shell.so";
    SHELL_XDG_DATA_DIRS = schemaDataDirs;
    SHELL_GTKX_GI = "${gtkxGi}";
    SHELL_GIR_DIR = "${girSysroot}/share/gir-1.0";

    shellHook = ''
      export PS1="\[\e[1;34m\][dev-shell]\[\e[0m\] $PS1"

      # Find repo root whether invoked from root or any subdirectory
      repo_dir=""
      dir="$PWD"
      while [[ "$dir" != "/" ]]; do
        if [[ -f "$dir/package.json" && -f "$dir/shell/src/shell.ts" ]]; then
          repo_dir="$dir"
          break
        fi
        dir="$(dirname "$dir")"
      done

      if [[ -n "$repo_dir" ]]; then
        lock_hash="$(sha256sum "$repo_dir/bun.lock" | cut -d' ' -f1)"
        lock_stamp="$repo_dir/node_modules/.lock-hash"
        if [[ ! -d "$repo_dir/node_modules/@gtkx" ]] \
          || [[ ! -d "$repo_dir/node_modules/typescript" ]] \
          || [[ "$(cat "$lock_stamp" 2>/dev/null || true)" != "$lock_hash" ]]; then
          if bun install --frozen-lockfile --cwd "$repo_dir"; then
            printf '%s\n' "$lock_hash" > "$lock_stamp"
          else
            echo "bun install failed, falling back to Nix-cached node_modules..." >&2
            rm -rf "$repo_dir/node_modules"
            cp -a "${shellNodeModules}/node_modules" "$repo_dir/node_modules"
            chmod -R u+w "$repo_dir/node_modules"
            printf '%s\n' "$lock_hash" > "$lock_stamp"
          fi
        fi

        gi_dir="$repo_dir/node_modules/@gtkx/gi"
        gi_stamp="$gi_dir/.nix-store-path"
        if [[ ! -d "$gi_dir" || "$(cat "$gi_stamp" 2>/dev/null || true)" != "${gtkxGi}" ]]; then
          mkdir -p "$repo_dir/node_modules/@gtkx"
          rm -rf "$gi_dir"
          cp -R "${gtkxGi}" "$gi_dir"
          chmod -R u+w "$gi_dir"
          printf '%s\n' "${gtkxGi}" > "$gi_stamp"
        fi
      fi
    '';
  };
in
{
  inherit
    desktopShell
    desktopShellCtl
    gtkxGi
    shellNodeModules
    devShell
    ;
}
