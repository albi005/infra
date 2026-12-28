import { existsSync, realpathSync, unlinkSync, watch, type FSWatcher } from "node:fs";
import { join, resolve } from "node:path";
import { Effect, Option } from "effect";
import { Argument, Command, Flag, Prompt } from "effect/cli";
import { runInteractive } from "../lib/proc.ts";
import {
  atomicCopyFile,
  getConfigHome,
  getDevModePath,
  getNixCurrentDir,
  inspectStatus,
  isDirectorySync,
  lexistsSync,
  listFilesRecursive,
  normalizeRelPath,
  pruneEmptyParents,
  readActiveDevMode,
  readAppliedState,
  readManifest,
  resolveRepoXdgDir,
  saveAppliedState,
  sha256FileSync,
  writeJsonAtomic,
  type ConfigEntry,
} from "../lib/xdg-config.ts";

const c = {
  reset: "\x1b[0m",
  bold: "\x1b[1m",
  dim: "\x1b[90m",
  red: "\x1b[31m",
  green: "\x1b[32m",
  yellow: "\x1b[33m",
  blue: "\x1b[34m",
  magenta: "\x1b[35m",
  cyan: "\x1b[36m",
} as const;

const formatEntry = (entry: ConfigEntry): string => {
  switch (entry.status) {
    case "modified":
      return entry.isDirectory
        ? `${c.yellow}M${c.reset}  ${entry.path} ${c.dim}(target is a directory)${c.reset}`
        : `${c.yellow}M${c.reset}  ${entry.path}`;
    case "conflict":
      return `${c.red}C${c.reset}  ${entry.path} ${c.dim}(modified locally + upstream Nix update)${c.reset}`;
    case "deleted":
      return `${c.red}D${c.reset}  ${entry.path} ${c.dim}(missing from ~/.config)${c.reset}`;
    case "outdated":
      return `${c.cyan}U${c.reset}  ${entry.path} ${c.dim}(outdated; run 'dev config sync')${c.reset}`;
    case "untracked":
      return `${c.magenta}?${c.reset}  ${entry.path} ${c.dim}(untracked in tracked dir)${c.reset}`;
    case "clean":
      return `${c.dim}   ${entry.path}${c.reset}`;
  }
};

const printStatus = (showAll: boolean): void => {
  const report = inspectStatus();

  if (report.legacySymlinkTarget) {
    console.log(
      `${c.yellow}Note:${c.reset} ${report.configHome} is still symlinked to ${report.legacySymlinkTarget}.\n` +
        `Run \`nh os switch\` or \`comin fetch\` to auto-migrate it to a real directory.\n`,
    );
  }

  if (report.devMode) {
    console.log(
      `${c.cyan}Dev mode active${c.reset} (pid ${report.devMode.pid}) — watching ${c.bold}${report.devMode.repoXdgDir}${c.reset}\n`,
    );
  }

  const dirty = report.entries.filter((e) => e.status !== "clean");
  const cleanCount = report.entries.filter((e) => e.status === "clean").length;

  if (dirty.length === 0 && !showAll) {
    console.log(`${c.green}Clean${c.reset} — all ${cleanCount} Nix-managed config file(s) match the active generation.`);
    return;
  }

  for (const entry of showAll ? report.entries : dirty) {
    console.log(formatEntry(entry));
  }

  if (dirty.length > 0) {
    const driftedCount = dirty.filter((e) => e.status === "modified" || e.status === "conflict").length;
    if (driftedCount > 0) {
      console.log(
        `\n${c.dim}Tip: \`dev config diff\` to inspect, \`dev config pull\` to import into infra repo, \`dev config reset\` to revert.${c.reset}`,
      );
    }
  }
};

const allFlag = (description: string) =>
  Flag.Boolean("all").pipe(
    Flag.withAlias("a"),
    Flag.withDescription(description),
    Flag.withoutNegation,
    Flag.withDefault(false),
  );

const repoDirFlag = Flag.String("dir").pipe(
  Flag.withDescription("Path to infra repo or xdg-config-home directory"),
  Flag.optional,
);

const statusCommand = Command.make("status", {
  all: allFlag("Include clean Nix-managed files in output"),
}).pipe(
  Command.withDescription("Show status of Nix-managed ~/.config files and external changes"),
  Command.withHandler(({ all }) =>
    Effect.sync(() => {
      printStatus(all);
    }),
  ),
);

const diffCommand = Command.make("diff", {
  files: Argument.String("files").pipe(
    Argument.variadic(),
    Argument.withDescription("Specific relative config paths to diff (default: all modified)"),
  ),
  patch: Flag.Boolean("patch").pipe(
    Flag.withAlias("p"),
    Flag.withDescription("Force standard unified diff instead of external difftool"),
    Flag.withoutNegation,
    Flag.withDefault(false),
  ),
  repo: Flag.Boolean("repo").pipe(
    Flag.withDescription("Diff against local repo xdg-config-home/ instead of active Nix generation"),
    Flag.withoutNegation,
    Flag.withDefault(false),
  ),
  dir: repoDirFlag,
}).pipe(
  Command.withDescription("Show diffs for externally modified ~/.config files"),
  Command.withHandler(({ files, patch, repo, dir }) =>
    Effect.sync(() => {
      const report = inspectStatus();
      const repoXdgDir = repo ? resolveRepoXdgDir(Option.getOrUndefined(dir)) : null;

      const targets =
        files.length > 0
          ? files.map((f) => normalizeRelPath(f, report.configHome, repoXdgDir))
          : repoXdgDir
            ? [...new Set([...Object.keys(report.manifest.files), ...listFilesRecursive(repoXdgDir)])].sort()
            : report.entries
                .filter(
                  (e) =>
                    e.status === "modified" ||
                    e.status === "conflict" ||
                    e.status === "deleted" ||
                    e.status === "outdated",
                )
                .map((e) => e.path);

      if (targets.length === 0) {
        console.log("No modified managed config files.");
        return;
      }

      let showedAny = false;
      for (const rel of targets) {
        const basePath = repoXdgDir
          ? join(repoXdgDir, rel)
          : join(report.nixCurrentDir, "files", rel);
        const livePath = join(report.configHome, rel);

        if (isDirectorySync(livePath)) {
          console.error(`Skipping ${rel}: ${livePath} is a directory.`);
          continue;
        }
        if (isDirectorySync(basePath)) {
          console.error(`Skipping ${rel}: ${basePath} is a directory.`);
          continue;
        }

        const left = existsSync(basePath) ? basePath : "/dev/null";
        const right = existsSync(livePath) ? livePath : "/dev/null";
        if (left === "/dev/null" && right === "/dev/null") {
          console.error(`Unknown config path: ${rel}`);
          continue;
        }
        if (left !== "/dev/null" && right !== "/dev/null" && sha256FileSync(left) === sha256FileSync(right)) {
          continue;
        }

        showedAny = true;
        const label = repoXdgDir ? `repo/${rel}` : `nix/${rel}`;
        console.log(`${c.bold}=== ${label}  ->  ~/.config/${rel} ===${c.reset}`);
        const args = ["git", "diff", "--no-index"];
        if (patch) args.push("--no-ext-diff");
        args.push("--", left, right);
        Bun.spawnSync(args, { stdio: ["inherit", "inherit", "inherit"] });
      }

      if (!showedAny) {
        console.log("No differences found.");
      }
    }),
  ),
);

const pullCommand = Command.make("pull", {
  files: Argument.String("files").pipe(
    Argument.variadic(),
    Argument.withDescription("Relative config paths to copy from ~/.config into repo/xdg-config-home"),
  ),
  all: allFlag("Pull all modified managed files without prompting"),
  dir: repoDirFlag,
}).pipe(
  Command.withDescription("Import externally modified ~/.config files into infra/xdg-config-home"),
  Command.withHandler(({ files, all, dir }) =>
    Effect.gen(function* () {
      const report = inspectStatus();
      const repoXdgDir = resolveRepoXdgDir(Option.getOrUndefined(dir));

      if (!existsSync(repoXdgDir)) {
        console.error(`Error: target directory not found: ${repoXdgDir}`);
        process.exit(1);
      }

      let selected: Array<string>;
      if (files.length > 0) {
        selected = files.map((f) => normalizeRelPath(f, report.configHome, repoXdgDir));
      } else {
        const candidates = report.entries.filter(
          (e) =>
            !e.isDirectory &&
            (e.status === "modified" || e.status === "conflict" || e.status === "untracked"),
        );
        if (candidates.length === 0) {
          console.log("Nothing to pull — no modified or untracked config files.");
          return;
        }
        if (all) {
          selected = candidates
            .filter((e) => e.status === "modified" || e.status === "conflict")
            .map((e) => e.path);
          if (selected.length === 0) {
            console.log("No modified managed files to pull (pass untracked paths explicitly to import them).");
            return;
          }
        } else if (!process.stdin.isTTY) {
          console.error("Non-interactive terminal: pass file paths or --all.");
          process.exit(1);
        } else {
          selected = yield* Prompt.run(
            Prompt.MultiSelect({
              message: `Select ~/.config files to pull into ${repoXdgDir}`,
              choices: candidates.map((e) => ({
                title: `${e.status === "untracked" ? "?" : e.status === "conflict" ? "C" : "M"} ${e.path}`,
                value: e.path,
                selected: e.status !== "untracked",
              })),
            }),
          );
        }
      }

      if (selected.length === 0) {
        console.log("No files selected.");
        return;
      }

      let pulled = 0;
      for (const rel of selected) {
        const src = join(report.configHome, rel);
        if (!existsSync(src)) {
          console.error(`Skipping ${rel}: ${src} does not exist.`);
          continue;
        }
        if (isDirectorySync(src)) {
          console.error(`Skipping ${rel}: ${src} is a directory.`);
          continue;
        }
        const dst = join(repoXdgDir, rel);
        atomicCopyFile(src, dst);
        console.log(`${c.green}Pulled${c.reset} ~/.config/${rel} -> ${dst}`);
        pulled++;
      }

      if (pulled > 0) {
        console.log(`\nReview with \`git -C ${resolve(repoXdgDir, "..")} diff\` and commit when ready.`);
      }
    }),
  ),
);

const resetCommand = Command.make("reset", {
  files: Argument.String("files").pipe(
    Argument.variadic(),
    Argument.withDescription("Relative config paths to restore from the active Nix generation"),
  ),
  all: allFlag("Reset all modified, conflicted, deleted, or outdated managed files without prompting"),
}).pipe(
  Command.withDescription("Discard external modifications in ~/.config and restore Nix-managed files"),
  Command.withHandler(({ files, all }) =>
    Effect.gen(function* () {
      const report = inspectStatus();

      let selected: Array<string>;
      if (files.length > 0) {
        selected = files.map((f) => normalizeRelPath(f, report.configHome));
      } else {
        const candidates = report.entries.filter(
          (e) => e.status === "modified" || e.status === "conflict" || e.status === "deleted" || e.status === "outdated",
        );
        if (candidates.length === 0) {
          console.log("All Nix-managed config files are already clean.");
          return;
        }
        if (all) {
          selected = candidates.map((e) => e.path);
        } else if (!process.stdin.isTTY) {
          console.error("Non-interactive terminal: pass file paths or --all.");
          process.exit(1);
        } else {
          const statusBadge = (status: ConfigEntry["status"]): string => {
            switch (status) {
              case "modified":
                return "M";
              case "conflict":
                return "C";
              case "deleted":
                return "D";
              case "outdated":
                return "U";
              default:
                return status.slice(0, 1).toUpperCase();
            }
          };
          selected = yield* Prompt.run(
            Prompt.MultiSelect({
              message: "Select ~/.config files to reset to the active Nix generation",
              choices: candidates.map((e) => ({
                title: `${statusBadge(e.status)} ${e.path}`,
                value: e.path,
              })),
            }),
          );
        }
      }

      if (selected.length === 0) {
        console.log("No files selected.");
        return;
      }

      const nextApplied: Record<string, { readonly sha256: string }> = { ...report.applied.files };
      for (const rel of selected) {
        const meta = report.manifest.files[rel];
        if (!meta) {
          console.error(`Skipping ${rel}: not a Nix-managed file.`);
          continue;
        }
        const src = join(report.nixCurrentDir, "files", rel);
        const dst = join(report.configHome, rel);
        if (isDirectorySync(dst)) {
          console.error(`Skipping ${rel}: ${dst} is a directory (remove it manually before resetting).`);
          continue;
        }
        atomicCopyFile(src, dst, meta.executable);
        nextApplied[rel] = { sha256: meta.sha256 };
        console.log(`${c.cyan}Restored${c.reset} ~/.config/${rel}`);
      }

      saveAppliedState(nextApplied);
    }),
  ),
);

const syncCommand = Command.make("sync").pipe(
  Command.withDescription("Reconcile ~/.config with the active Nix generation (runs xdg-config-sync)"),
  Command.withHandler(() =>
    Effect.sync(() => {
      const bin = Bun.which("xdg-config-sync");
      if (!bin) {
        console.error("Error: xdg-config-sync not found in PATH. Run `nh os switch` first.");
        process.exit(1);
      }
      runInteractive([bin]);
    }),
  ),
);

const isTempEditorFile = (rel: string): boolean => {
  const base = rel.split("/").pop() ?? rel;
  return (
    base === ".gitignore" ||
    base.endsWith("~") ||
    base.endsWith(".swp") ||
    base.endsWith(".swo") ||
    base.endsWith(".tmp") ||
    base.startsWith(".#") ||
    (base.startsWith("#") && base.endsWith("#"))
  );
};

const devCommand = Command.make("dev", {
  dir: repoDirFlag,
  noRestore: Flag.Boolean("no-restore").pipe(
    Flag.withDescription("Leave dev-synced files in ~/.config on exit instead of restoring Nix versions"),
    Flag.withoutNegation,
    Flag.withDefault(false),
  ),
}).pipe(
  Command.withDescription("Hot-reload mode: live-sync repo/xdg-config-home/ -> ~/.config (Ctrl+C restores Nix)"),
  Command.withHandler(({ dir, noRestore }) =>
    Effect.suspend(() => {
      const existingDev = readActiveDevMode();
      if (existingDev) {
        console.error(
          `Error: dev config dev is already running (pid ${existingDev.pid}, watching ${existingDev.repoXdgDir}).`,
        );
        process.exit(1);
      }

      const configHome = getConfigHome();
      const nixCurrentDir = getNixCurrentDir();
      const manifest = readManifest();
      const applied = readAppliedState();
      const repoXdgDir = resolveRepoXdgDir(Option.getOrUndefined(dir));

      if (!existsSync(repoXdgDir)) {
        console.error(`Error: ${repoXdgDir} does not exist.`);
        process.exit(1);
      }

      if (existsSync(configHome) && realpathSync(configHome) === realpathSync(repoXdgDir)) {
        console.error(
          `Error: ${configHome} is still symlinked to ${repoXdgDir}.\nRun \`nh os switch\` first to migrate ~/.config to a real directory before using \`dev config dev\`.`,
        );
        process.exit(1);
      }

      const log = (msg: string) =>
        console.log(`${c.dim}[${new Date().toTimeString().slice(0, 8)}]${c.reset} ${msg}`);

      const touchedFiles = new Set<string>();
      const createdByDev = new Set<string>();
      const lastWrittenHash = new Map<string, string>();
      const pendingTimers = new Map<string, ReturnType<typeof setTimeout>>();
      let watcher: FSWatcher | null = null;

      const persistDevState = () => {
        writeJsonAtomic(getDevModePath(), {
          pid: process.pid,
          repoXdgDir,
          startedAt: new Date().toISOString(),
          touchedFiles: [...touchedFiles].sort(),
        });
      };

      const readCurrentManifest = () => {
        try {
          return readManifest();
        } catch {
          return manifest;
        }
      };

      const syncOneFromRepo = (rel: string, initial: boolean) => {
        if (isTempEditorFile(rel)) return;
        const src = join(repoXdgDir, rel);
        const dst = join(configHome, rel);

        if (!existsSync(src)) {
          // Deleted in repo during dev session: restore Nix version or remove dev-only file
          if (!initial && touchedFiles.has(rel)) {
            if (isDirectorySync(dst)) {
              log(`${c.yellow}Preserved${c.reset} ${rel} ${c.dim}(target is a directory)${c.reset}`);
              return;
            }
            const expected = lastWrittenHash.get(rel);
            if (existsSync(dst) && expected && sha256FileSync(dst) !== expected) {
              log(
                `${c.yellow}Preserved${c.reset} ${rel} ${c.dim}(modified externally during dev session)${c.reset}`,
              );
              return;
            }
            const currentManifest = readCurrentManifest();
            const nixMeta = currentManifest.files[rel];
            const nixSrc = join(nixCurrentDir, "files", rel);
            if (nixMeta && existsSync(nixSrc)) {
              const restoredHash = atomicCopyFile(nixSrc, dst, nixMeta.executable);
              lastWrittenHash.set(rel, restoredHash);
              log(`${c.yellow}Deleted in repo -> restored Nix${c.reset} ${rel}`);
            } else if (createdByDev.has(rel) && existsSync(dst)) {
              unlinkSync(dst);
              pruneEmptyParents(dst, configHome);
              log(`${c.yellow}Deleted in repo -> removed${c.reset} ${rel}`);
            } else if (existsSync(dst)) {
              log(
                `${c.yellow}Preserved${c.reset} ${rel} ${c.dim}(pre-existing unmanaged file in ~/.config)${c.reset}`,
              );
            }
          }
          return;
        }

        if (isDirectorySync(src)) return;
        if (isDirectorySync(dst)) {
          log(`${c.yellow}Skipped${c.reset} ${rel} ${c.dim}(target in ~/.config is a directory)${c.reset}`);
          return;
        }

        const repoHash = sha256FileSync(src);
        const currentManifest = readCurrentManifest();
        const nixMeta = currentManifest.files[rel];
        const baseHash = applied.files[rel]?.sha256;
        const existedBefore = lexistsSync(dst);

        if (existsSync(dst)) {
          const liveHash = sha256FileSync(dst);
          if (liveHash === repoHash) {
            return;
          }

          if (initial) {
            if (nixMeta === undefined) {
              log(
                `${c.yellow}Skipped${c.reset} ${rel} ${c.dim}(pre-existing unmanaged file in ~/.config — save in repo to override)${c.reset}`,
              );
              return;
            }
            const isLocallyDrifted =
              liveHash !== nixMeta.sha256 &&
              (baseHash === undefined || liveHash !== baseHash);
            if (isLocallyDrifted) {
              log(
                `${c.yellow}Skipped${c.reset} ${rel} ${c.dim}(has external changes in ~/.config — save in repo to override or run 'dev config diff')${c.reset}`,
              );
              return;
            }
          }
        } else if (initial && existedBefore && nixMeta === undefined) {
          log(
            `${c.yellow}Skipped${c.reset} ${rel} ${c.dim}(pre-existing unmanaged symlink in ~/.config — save in repo to override)${c.reset}`,
          );
          return;
        }

        const hash = atomicCopyFile(src, dst);
        if (!existedBefore && !touchedFiles.has(rel)) {
          createdByDev.add(rel);
        }
        touchedFiles.add(rel);
        lastWrittenHash.set(rel, hash);
        persistDevState();
        log(`${c.cyan}Synced${c.reset} ${rel}`);
      };

      let cleanedUp = false;
      const cleanup = () => {
        if (cleanedUp) return;
        cleanedUp = true;
        try {
          watcher?.close();
          for (const timer of pendingTimers.values()) clearTimeout(timer);
          pendingTimers.clear();

          if (!noRestore && touchedFiles.size > 0) {
            log("Restoring Nix-managed config files...");
            const currentManifest = readCurrentManifest();
            const nextApplied: Record<string, { readonly sha256: string }> = { ...readAppliedState().files };
            for (const rel of [...touchedFiles].sort()) {
              const dst = join(configHome, rel);
              if (isDirectorySync(dst)) {
                log(`${c.yellow}Preserved${c.reset} ${rel} ${c.dim}(target is a directory)${c.reset}`);
                continue;
              }
              const expected = lastWrittenHash.get(rel);
              if (existsSync(dst) && expected && sha256FileSync(dst) !== expected) {
                log(
                  `${c.yellow}Preserved${c.reset} ${rel} ${c.dim}(modified externally during dev session)${c.reset}`,
                );
                continue;
              }
              const nixMeta = currentManifest.files[rel];
              const nixSrc = join(nixCurrentDir, "files", rel);
              if (nixMeta && existsSync(nixSrc)) {
                atomicCopyFile(nixSrc, dst, nixMeta.executable);
                nextApplied[rel] = { sha256: nixMeta.sha256 };
                log(`${c.green}Restored${c.reset} ${rel}`);
              } else if (createdByDev.has(rel) || rel in manifest.files) {
                if (existsSync(dst)) {
                  unlinkSync(dst);
                  pruneEmptyParents(dst, configHome);
                  log(`${c.green}Removed dev-only${c.reset} ${rel}`);
                }
                delete nextApplied[rel];
              } else if (existsSync(dst)) {
                log(
                  `${c.yellow}Preserved${c.reset} ${rel} ${c.dim}(pre-existing unmanaged file in ~/.config)${c.reset}`,
                );
              }
            }
            saveAppliedState(nextApplied);
          }
        } finally {
          try {
            unlinkSync(getDevModePath());
          } catch {
            // ignore
          }
        }
      };

      try {
        persistDevState();

        // Initial sync of files that differ between repo and clean ~/.config
        for (const rel of listFilesRecursive(repoXdgDir)) {
          syncOneFromRepo(rel, true);
        }

        watcher = watch(repoXdgDir, { recursive: true }, (_event, filename) => {
          if (!filename) return;
          const rel = filename.split("\\").join("/");
          if (isTempEditorFile(rel)) return;
          const prev = pendingTimers.get(rel);
          if (prev) clearTimeout(prev);
          pendingTimers.set(
            rel,
            setTimeout(() => {
              pendingTimers.delete(rel);
              try {
                syncOneFromRepo(rel, false);
              } catch (err) {
                log(`${c.red}Failed syncing ${rel}:${c.reset} ${String(err)}`);
              }
            }, 60),
          );
        });
      } catch (err) {
        cleanup();
        throw err;
      }

      log(
        `Watching ${c.bold}${repoXdgDir}${c.reset} -> ${c.bold}${configHome}${c.reset} — ` +
          (noRestore ? "Ctrl+C exits (keeping synced files)." : "Ctrl+C restores Nix-managed files."),
      );

      return Effect.never.pipe(Effect.ensuring(Effect.sync(cleanup)));
    }),
  ),
);

export const configCommand = Command.make("config").pipe(
  Command.withDescription("Inspect, diff, import, reset, or hot-reload Nix-managed ~/.config dotfiles"),
  Command.withHandler(() =>
    Effect.sync(() => {
      printStatus(false);
    }),
  ),
  Command.withSubcommands([statusCommand, diffCommand, pullCommand, resetCommand, syncCommand, devCommand]),
);
