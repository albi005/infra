# Declarative, writable XDG config management (`xdg-config-home/` -> `~/.config`).
#
# Instead of symlinking `~/.config` to `~/src/infra/xdg-config-home` (which couples
# live app configs to git branch/worktree state and dumps app state into the repo),
# Nix deploys tracked files as normal writable copies into a real `~/.config` directory
# and tracks the deployed baseline in `~/.local/state/xdg-config/applied.json`.
#
# On every NixOS / comin switch:
#   - Unmodified files (matching the previous baseline) are updated automatically.
#   - Externally modified files (e.g. Albert settings, mimeapps.list) are preserved
#     and reported by `dev config status` / `dev config diff`.
#   - Active `dev config dev` sessions are respected and never clobbered.
{
  lib,
  pkgs,
  ...
}:
let
  cleanXdgSrc = lib.cleanSourceWith {
    src = ../xdg-config-home;
    filter = path: _type: baseNameOf (toString path) != ".gitignore";
  };

  # Runtime-only files/dirs inside tracked app directories that `dev config status`
  # should not report as untracked config files.
  untrackedIgnore = [
    "albert/config.lock"
    "albert/snippets"
  ];

  xdgConfigBundle =
    pkgs.runCommand "xdg-config-bundle"
      {
        nativeBuildInputs = [ pkgs.python3 ];
        UNTRACKED_IGNORE = builtins.toJSON untrackedIgnore;
      }
      ''
        mkdir -p "$out/files"
        cp -r --no-preserve=ownership --preserve=mode "${cleanXdgSrc}/." "$out/files/"
        rm -f "$out/files/.gitignore"

        python3 - "$out" <<'PY'
        import hashlib, json, os, sys

        out_dir = sys.argv[1]
        files_dir = os.path.join(out_dir, "files")
        files = {}
        dirs = set()

        for root, _dirnames, filenames in os.walk(files_dir):
            for name in sorted(filenames):
                full = os.path.join(root, name)
                rel = os.path.relpath(full, files_dir).replace(os.sep, "/")
                st = os.stat(full)
                h = hashlib.sha256()
                with open(full, "rb") as f:
                    for chunk in iter(lambda: f.read(65536), b""):
                        h.update(chunk)
                digest = h.hexdigest()
                executable = bool(st.st_mode & 0o111)
                files[rel] = {
                    "sha256": digest,
                    "executable": executable,
                }
                if "/" in rel:
                    dirs.add(rel.split("/", 1)[0])

        manifest = {
            "version": 1,
            "storePath": out_dir,
            "files": dict(sorted(files.items())),
            "dirs": sorted(dirs),
            "untrackedIgnore": json.loads(os.environ["UNTRACKED_IGNORE"]),
        }

        with open(os.path.join(out_dir, "manifest.json"), "w", encoding="utf-8") as f:
            json.dump(manifest, f, indent=2)
            f.write("\n")
        PY
      '';

  xdgConfigMigrate =
    pkgs.writers.writePython3Bin "xdg-config-migrate" { flakeIgnore = [ "E501" ]; }
      ''
        import ctypes
        import errno
        import glob
        import json
        import os
        import shutil
        import subprocess
        import sys
        import tempfile

        MANIFEST_PATH = "${xdgConfigBundle}/manifest.json"
        GIT_BIN = "${pkgs.git}/bin/git"
        AT_FDCWD = -100
        RENAME_EXCHANGE = 2


        def get_tracked_files(repo_root: str) -> set[str]:
            try:
                proc = subprocess.run(
                    [GIT_BIN, "-C", repo_root, "ls-files", "-z", "--", "xdg-config-home/"],
                    check=True,
                    capture_output=True,
                )
                prefix = "xdg-config-home/"
                paths = set()
                for raw in proc.stdout.split(b"\0"):
                    if not raw:
                        continue
                    p = raw.decode("utf-8", errors="surrogateescape")
                    if p.startswith(prefix):
                        rel = p[len(prefix):]
                        if rel and rel != ".gitignore":
                            paths.add(rel)
                if paths:
                    return paths
            except Exception as exc:
                print(f"xdg-config-migrate: git ls-files failed ({exc}), falling back to Nix manifest", file=sys.stderr)

            with open(MANIFEST_PATH, "r", encoding="utf-8") as f:
                manifest = json.load(f)
            return set(manifest["files"].keys())


        def move_entry(src: str, dst: str) -> None:
            try:
                os.rename(src, dst)
            except OSError as exc:
                if exc.errno == errno.EXDEV:
                    shutil.move(src, dst)
                else:
                    raise


        def migrate_tree(
            src_dir: str,
            dst_dir: str,
            rel_prefix: str,
            tracked_files: set[str],
            tracked_dirs: set[str],
            moved_entries: list[tuple[str, str]],
        ) -> None:
            with os.scandir(src_dir) as it:
                for entry in it:
                    rel = entry.name if not rel_prefix else f"{rel_prefix}/{entry.name}"
                    dst_path = os.path.join(dst_dir, entry.name)

                    if rel == ".gitignore":
                        continue

                    try:
                        if rel in tracked_files:
                            shutil.copy2(entry.path, dst_path, follow_symlinks=False)
                        elif rel in tracked_dirs and entry.is_dir(follow_symlinks=False):
                            os.makedirs(dst_path, exist_ok=True)
                            migrate_tree(
                                entry.path,
                                dst_path,
                                rel,
                                tracked_files,
                                tracked_dirs,
                                moved_entries,
                            )
                            shutil.copystat(entry.path, dst_path)
                        else:
                            move_entry(entry.path, dst_path)
                            moved_entries.append((entry.path, dst_path))
                    except FileNotFoundError:
                        # Live apps can remove transient files/locks mid-walk; skip vanished entries.
                        continue


        def rollback_moves(moved_entries: list[tuple[str, str]], staging: str) -> bool:
            ok = True
            for orig_src, moved_dst in reversed(moved_entries):
                if not os.path.lexists(moved_dst):
                    continue
                try:
                    os.makedirs(os.path.dirname(orig_src), exist_ok=True)
                    move_entry(moved_dst, orig_src)
                except Exception as exc:
                    print(
                        f"xdg-config-migrate: rollback failed for {moved_dst} -> {orig_src}: {exc}",
                        file=sys.stderr,
                    )
                    ok = False
            if ok:
                try:
                    shutil.rmtree(staging)
                except Exception:
                    pass
            return ok


        def atomic_exchange(staging: str, config_home: str) -> None:
            libc = ctypes.CDLL("libc.so.6", use_errno=True)
            res = libc.renameat2(
                AT_FDCWD,
                os.fsencode(staging),
                AT_FDCWD,
                os.fsencode(config_home),
                RENAME_EXCHANGE,
            )
            if res == 0:
                os.unlink(staging)
                return

            err = ctypes.get_errno()
            if err in (errno.EINVAL, errno.ENOSYS, errno.EOPNOTSUPP):
                os.unlink(config_home)
                os.rename(staging, config_home)
                return

            raise OSError(err, os.strerror(err), staging, None, config_home)


        def main() -> int:
            home = os.environ["HOME"]
            config_home = os.path.normpath(
                os.environ.get("XDG_CONFIG_HOME") or os.path.join(home, ".config")
            )

            if not os.path.islink(config_home):
                return 0

            target = os.path.realpath(config_home)
            if os.path.basename(target) != "xdg-config-home" or not os.path.isdir(target):
                return 0

            repo_root = os.path.dirname(target)
            if not os.path.exists(os.path.join(repo_root, ".git")):
                return 0

            parent = os.path.dirname(os.path.abspath(config_home))
            existing_staging = sorted(glob.glob(os.path.join(parent, ".config.migrating.*")))
            if existing_staging:
                print(
                    f"xdg-config-migrate: refusing to migrate while previous staging dir(s) exist: {', '.join(existing_staging)}",
                    file=sys.stderr,
                )
                return 1

            tracked_files = get_tracked_files(repo_root)
            if not tracked_files:
                print("xdg-config-migrate: refusing to migrate with empty tracked file set", file=sys.stderr)
                return 1

            tracked_dirs: set[str] = set()
            for rel in tracked_files:
                parts = rel.split("/")
                for i in range(1, len(parts)):
                    tracked_dirs.add("/".join(parts[:i]))

            staging = tempfile.mkdtemp(prefix=".config.migrating.", dir=parent)
            os.chmod(staging, os.stat(target).st_mode & 0o7777)

            print(f"xdg-config-migrate: migrating {config_home} -> real directory (from {target})")
            moved_entries: list[tuple[str, str]] = []
            try:
                migrate_tree(target, staging, "", tracked_files, tracked_dirs, moved_entries)
                atomic_exchange(staging, config_home)
            except Exception:
                rolled_back = rollback_moves(moved_entries, staging)
                if rolled_back:
                    print(
                        "xdg-config-migrate: migration failed and was rolled back cleanly",
                        file=sys.stderr,
                    )
                else:
                    print(
                        f"xdg-config-migrate: migration failed; partial staging directory left at {staging}",
                        file=sys.stderr,
                    )
                raise

            print(f"xdg-config-migrate: migrated {config_home} to a real directory")
            return 0


        if __name__ == "__main__":
            sys.exit(main())
      '';

  xdgConfigSync = pkgs.writers.writePython3Bin "xdg-config-sync" { flakeIgnore = [ "E501" ]; } ''
    import hashlib
    import json
    import os
    import shutil
    import stat
    import subprocess
    import sys
    import tempfile

    BUNDLE_DIR = "${xdgConfigBundle}"


    def sha256_file(path: str) -> str:
        h = hashlib.sha256()
        with open(path, "rb") as f:
            for chunk in iter(lambda: f.read(65536), b""):
                h.update(chunk)
        return h.hexdigest()


    def is_pid_alive(pid: int) -> bool:
        if pid <= 0:
            return False
        try:
            os.kill(pid, 0)
            return True
        except ProcessLookupError:
            return False
        except PermissionError:
            return True


    def atomic_copy(src: str, dst: str, executable: bool) -> None:
        parent = os.path.dirname(dst)
        os.makedirs(parent, exist_ok=True)
        fd, tmp = tempfile.mkstemp(prefix=f".{os.path.basename(dst)}.", dir=parent)
        try:
            with os.fdopen(fd, "wb") as out_f, open(src, "rb") as in_f:
                shutil.copyfileobj(in_f, out_f)
            os.chmod(tmp, 0o755 if executable else 0o644)
            os.replace(tmp, dst)
        except Exception:
            try:
                os.unlink(tmp)
            except OSError:
                pass
            raise


    def write_json_atomic(path: str, data: dict) -> None:
        parent = os.path.dirname(path)
        os.makedirs(parent, exist_ok=True)
        fd, tmp = tempfile.mkstemp(prefix=f".{os.path.basename(path)}.", dir=parent)
        try:
            with os.fdopen(fd, "w", encoding="utf-8") as f:
                json.dump(data, f, indent=2)
                f.write("\n")
            os.replace(tmp, path)
        except Exception:
            try:
                os.unlink(tmp)
            except OSError:
                pass
            raise


    def maybe_notify_skipped(skipped_updates: list[str]) -> None:
        if not skipped_updates:
            return
        notify_send = shutil.which("notify-send")
        if not notify_send:
            for candidate in (
                "/run/current-system/sw/bin/notify-send",
                os.path.join(os.environ.get("HOME", ""), ".nix-profile/bin/notify-send"),
            ):
                if candidate and os.access(candidate, os.X_OK):
                    notify_send = candidate
                    break
        if not notify_send:
            return
        uid = os.getuid()
        bus = f"/run/user/{uid}/bus"
        if not os.path.exists(bus):
            return
        env = dict(os.environ)
        env.setdefault("DBUS_SESSION_BUS_ADDRESS", f"unix:path={bus}")
        body = ", ".join(skipped_updates[:4])
        if len(skipped_updates) > 4:
            body += f" (+{len(skipped_updates) - 4} more)"
        body += "\nRun `dev config diff` to review."
        try:
            subprocess.run(
                [
                    notify_send,
                    "-a",
                    "xdg-config",
                    "-i",
                    "dialog-warning",
                    "Nix skipped modified config(s)",
                    body,
                ],
                env=env,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                timeout=3,
                check=False,
            )
        except Exception:
            pass


    def prune_empty_parents(path: str, stop_at: str) -> None:
        cur = os.path.dirname(path)
        stop = os.path.abspath(stop_at)
        while os.path.abspath(cur) != stop and os.path.abspath(cur).startswith(stop + os.sep):
            try:
                os.rmdir(cur)
            except OSError:
                break
            cur = os.path.dirname(cur)


    def main() -> int:
        home = os.environ["HOME"]
        config_home = os.path.normpath(
            os.environ.get("XDG_CONFIG_HOME") or os.path.join(home, ".config")
        )
        state_dir = os.path.join(
            os.path.normpath(os.environ.get("XDG_STATE_HOME") or os.path.join(home, ".local", "state")),
            "xdg-config",
        )
        applied_path = os.path.join(state_dir, "applied.json")
        dev_mode_path = os.path.join(state_dir, "dev-mode.json")

        os.makedirs(config_home, exist_ok=True)
        os.makedirs(state_dir, exist_ok=True)

        if os.path.exists(dev_mode_path):
            try:
                with open(dev_mode_path, "r", encoding="utf-8") as f:
                    dev_state = json.load(f)
                pid = int(dev_state.get("pid", 0))
                if is_pid_alive(pid):
                    print(f"xdg-config-sync: dev mode active (pid {pid}), skipping reconciliation")
                    return 0
            except Exception:
                pass
            try:
                os.unlink(dev_mode_path)
            except OSError:
                pass

        with open(os.path.join(BUNDLE_DIR, "manifest.json"), "r", encoding="utf-8") as f:
            manifest = json.load(f)

        desired_files: dict = manifest["files"]

        applied_files: dict = {}
        first_run = not os.path.exists(applied_path)
        if not first_run:
            try:
                with open(applied_path, "r", encoding="utf-8") as f:
                    applied_data = json.load(f)
                applied_files = applied_data.get("files", {})
            except Exception:
                applied_files = {}
                first_run = True

        new_applied: dict = {}
        updated: list[str] = []
        removed: list[str] = []
        drifted: list[str] = []
        skipped_updates: list[str] = []

        for rel, meta in desired_files.items():
            src = os.path.join(BUNDLE_DIR, "files", rel)
            dst = os.path.join(config_home, rel)
            desired_hash = meta["sha256"]
            executable = bool(meta.get("executable", False))
            base_hash = applied_files.get(rel, {}).get("sha256")

            exists = os.path.lexists(dst)
            is_nix_symlink = (
                os.path.islink(dst) and os.readlink(dst).startswith("/nix/store/")
            )
            is_broken_symlink = os.path.islink(dst) and not os.path.exists(dst)

            if not exists or is_nix_symlink or is_broken_symlink:
                atomic_copy(src, dst, executable)
                new_applied[rel] = {"sha256": desired_hash}
                updated.append(rel)
                continue

            if os.path.isdir(dst):
                print(f"xdg-config-sync: skipping {rel} (target is a directory)", file=sys.stderr)
                new_applied[rel] = {"sha256": base_hash or desired_hash}
                drifted.append(rel)
                continue

            current_hash = sha256_file(dst)

            if current_hash == desired_hash:
                if os.path.islink(dst):
                    atomic_copy(src, dst, executable)
                else:
                    mode = os.stat(dst).st_mode
                    want_exec = executable
                    has_exec = bool(mode & stat.S_IXUSR)
                    if want_exec != has_exec or not (mode & stat.S_IWUSR):
                        os.chmod(dst, 0o755 if want_exec else 0o644)
                new_applied[rel] = {"sha256": desired_hash}
                continue

            if first_run:
                # Existing file on initial migration differs from Nix; preserve it
                # and record Nix's version as baseline so `dev config diff` shows it.
                new_applied[rel] = {"sha256": desired_hash}
                drifted.append(rel)
                continue

            if base_hash is not None and current_hash == base_hash:
                atomic_copy(src, dst, executable)
                new_applied[rel] = {"sha256": desired_hash}
                updated.append(rel)
            else:
                new_applied[rel] = {"sha256": base_hash or desired_hash}
                drifted.append(rel)
                if base_hash is not None and desired_hash != base_hash:
                    skipped_updates.append(rel)

        # Clean up files removed from xdg-config-home/ if unmodified locally.
        for rel, base_meta in applied_files.items():
            if rel in desired_files:
                continue
            dst = os.path.join(config_home, rel)
            base_hash = base_meta.get("sha256")
            if not os.path.lexists(dst) or os.path.isdir(dst):
                continue
            if not os.path.islink(dst) and base_hash is not None and sha256_file(dst) == base_hash:
                os.unlink(dst)
                prune_empty_parents(dst, config_home)
                removed.append(rel)
            else:
                print(
                    f"xdg-config-sync: leaving locally modified removed file {rel}",
                    file=sys.stderr,
                )

        write_json_atomic(applied_path, {"version": 1, "files": dict(sorted(new_applied.items()))})

        if updated:
            print(f"xdg-config-sync: updated {len(updated)} file(s): {', '.join(updated)}")
        if removed:
            print(f"xdg-config-sync: removed {len(removed)} file(s): {', '.join(removed)}")
        if skipped_updates:
            print(
                f"xdg-config-sync: skipped {len(skipped_updates)} locally modified file(s) with upstream updates: {', '.join(skipped_updates)}",
                file=sys.stderr,
            )
            maybe_notify_skipped(skipped_updates)
        elif drifted:
            print(
                f"xdg-config-sync: preserved {len(drifted)} locally modified file(s): {', '.join(drifted)}"
            )

        return 0


    if __name__ == "__main__":
        sys.exit(main())
  '';
in
{
  home-manager.users.albi =
    { lib, ... }:
    {
      home.packages = [ xdgConfigSync ];

      # Expose the active NixOS generation's desired config bundle to `dev config`.
      xdg.stateFile."xdg-config/nix-current".source = xdgConfigBundle;

      # One-time automatic migration off the legacy `~/.config -> ~/src/infra/xdg-config-home` symlink.
      home.activation.migrateXdgConfigHome = lib.hm.dag.entryBefore [ "checkLinkTargets" ] ''
        run ${xdgConfigMigrate}/bin/xdg-config-migrate
      '';

      # Deploy / reconcile writable dotfiles after Home Manager updates `nix-current`.
      home.activation.syncXdgConfig = lib.hm.dag.entryAfter [ "linkGeneration" ] ''
        run ${xdgConfigSync}/bin/xdg-config-sync
      '';
    };
}
