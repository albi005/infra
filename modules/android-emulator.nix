{
  pkgs,
  nixos-unstable,
  ...
}:
let
  androidComposition = nixos-unstable.androidenv.composeAndroidPackages {
    cmdLineToolsVersion = "latest";
    platformToolsVersion = "latest";
    platformVersions = [ "35" ];
    abiVersions = [ "x86_64" ];
    includeEmulator = true;
    includeSystemImages = true;
    systemImageTypes = [ "google_apis_playstore" ];
  };
  androidSdk = androidComposition.androidsdk.overrideAttrs (old: {
    postInstall = (old.postInstall or "") + ''
      if [ -d "$out/libexec/android-sdk/cmdline-tools" ] && [ ! -e "$out/libexec/android-sdk/cmdline-tools/latest" ]; then
        latest_dir=$(ls -1 "$out/libexec/android-sdk/cmdline-tools" | head -n 1)
        if [ -n "$latest_dir" ]; then
          ln -s "$latest_dir" "$out/libexec/android-sdk/cmdline-tools/latest"
        fi
      fi
    '';
  });
  androidHome = "${androidSdk}/libexec/android-sdk";
in
{
  environment.systemPackages = [
    androidSdk
    pkgs.ffmpeg-headless
  ];

  environment.variables = {
    ANDROID_HOME = androidHome;
    ANDROID_SDK_ROOT = androidHome;
  };

  users.users.albi.extraGroups = [ "kvm" ];

  systemd.user.services.t3code = {
    environment = {
      ANDROID_HOME = androidHome;
      ANDROID_SDK_ROOT = androidHome;
      # Keep emulator windowless with software GL (t3code starts at boot before any DISPLAY).
      EXPO_DEVICE_HUB_EMULATOR_EXTRA_ARGS = "-no-window -no-audio -gpu swiftshader_indirect";
    };
  };
}
