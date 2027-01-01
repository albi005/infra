{
  description = "Albi's infra & NixOS config";

  inputs = {
    nixos-2611.url = "github:NixOS/nixpkgs/nixos-26.11";
    nixos-unstable.url = "github:NixOS/nixpkgs/nixos-unstable";

    # Used only for custom `packages` below (`modelsim`, `quartus-ii-13_1`,
    # `kcl-language-server`); not passed to NixOS hosts.
    nixos-2511.url = "github:NixOS/nixpkgs/nixos-25.11";

    # checks for unsaved or uncommitted changes
    git-leave.url = "github:mrnossiom/git-leave";
    git-leave.inputs.nixpkgs.follows = "nixos-unstable";

    # Using Nix, configure stuff that goes into your /home.
    # Option search: https://home-manager-options.extranix.com/
    home-manager.url = "github:nix-community/home-manager/release-26.11";
    home-manager.inputs.nixpkgs.follows = "nixos-2611";

    # nix-based theming https://nix-community.github.io/stylix/installation.html#nixos
    stylix.url = "github:nix-community/stylix/release-26.11";
    stylix.inputs.nixpkgs.follows = "nixos-2611";

    # nix-based neovim distro
    nvf.url = "github:NotAShelf/nvf";
    nvf.inputs.nixpkgs.follows = "nixos-unstable";

    # helix-editor language-server that sends wakatime (coding time tracker) heartbeats
    wakatime-ls.url = "github:mrnossiom/wakatime-ls";
    wakatime-ls.inputs.nixpkgs.follows = "nixos-unstable";

    # firefox fork
    zen-browser.url = "github:0xc000022070/zen-browser-flake";

    # chromium fork
    helium-browser.url = "github:schembriaiden/helium-browser-nix-flake";
    helium-browser.inputs.nixpkgs.follows = "nixos-unstable";

    # t3code, auto-updated to the latest non-prerelease
    nix-t3code.url = "github:limwa/nix-t3code";

    # AI coding agents, auto-updated daily with Numtide binary cache
    llm-agents.url = "github:numtide/llm-agents.nix";

    # fancy UI showing what's happening at boot instead of just boring logs
    bootvine.url = "git+https://codeberg.org/wvhulle/bootvine";
    bootvine.inputs.nixpkgs.follows = "nixos-unstable";

    # GTK4 layer-shell & desktop protocol libraries (notifd, mpris, wireplumber, battery, tray)
    astal.url = "github:aylur/astal";
    astal.inputs.nixpkgs.follows = "nixos-2611";

    # pull-based NixOS GitOps deployment daemon
    comin.url = "github:nlewo/comin";
    comin.inputs.nixpkgs.follows = "nixos-2611";

    # personal apps (once alb1.hu adds its own flake.nix, drop `flake = false`)
    alb1 = {
      url = "github:albi005/alb1.hu";
      flake = false;
    };

    receptesch = {
      url = "github:albi005/Receptesch/rewrite/tanstack-start";
      inputs.nixpkgs.follows = "nixos-2611";
    };

    # commute-runner.url = "github:albi005/commute-runner";
    # commute-runner.inputs.nixpkgs.follows = "nixos-2611";
  };

  outputs =
    inputs:
    let
      system = "x86_64-linux";

      nixos-unstable = import inputs.nixos-unstable {
        inherit system;
        config = {
          allowUnfree = true;
          android_sdk.accept_license = true;
        };
      };

      llm-agents = inputs.llm-agents.packages.${system};

      pkgs2511 = import inputs.nixos-2511 {
        inherit system;
        config.allowUnfree = true;
      };

      pkgs2611 = import inputs.nixos-2611 {
        inherit system;
        config.allowUnfree = true;
      };

      shellPkgs = import ./shell {
        lib = pkgs2611.lib;
        pkgs = pkgs2611;
        inherit nixos-unstable;
        astalPkgs = inputs.astal.packages.${system};
      };

      mkHost =
        hostname:
        inputs.nixos-2611.lib.nixosSystem {
          inherit system;
          specialArgs = {
            inherit inputs nixos-unstable llm-agents;
          };
          modules = [
            inputs.home-manager.nixosModules.home-manager
            inputs.stylix.nixosModules.stylix
            inputs.bootvine.nixosModules.default
            inputs.comin.nixosModules.comin
            ./hosts/${hostname}/configuration.nix
          ];
        };
    in
    {
      packages.${system} = {
        modelsim = pkgs2511.callPackage ./pkgs/modelsim { };
        quartus-ii-13_1 = pkgs2511.callPackage ./pkgs/quartus-ii-13_1 { };
        kcl-language-server = pkgs2511.callPackage ./pkgs/kcl-language-server { };
        desktop-shell = shellPkgs.desktopShell;
      };

      devShells.${system} = {
        default = shellPkgs.devShell;
        shell = shellPkgs.devShell;
      };

      nixosConfigurations = {
        iron = mkHost "iron";
        netherite = mkHost "netherite";
        redstone = mkHost "redstone";
        slime = mkHost "slime";
        water = mkHost "water";
      };
    };
}
