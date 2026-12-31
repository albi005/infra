import { existsSync, statSync, watch, type FSWatcher } from "node:fs";
import { basename, dirname, join } from "node:path";
import { Atom } from "effect/reactivity";
import {
  getConfigHome,
  getNixCurrentDir,
  getStateDir,
  inspectStatus,
  isIgnoredUntracked,
  type ConfigEntry,
  type DevModeState,
  type EntryStatus,
  type Manifest,
} from "../cli/lib/xdg-config.ts";
import { registry } from "../ui/runtime.ts";
import { execCommand, spawnDetached } from "./system.ts";

export interface ConfigStatusState {
  readonly dirty: readonly ConfigEntry[];
  readonly devMode: DevModeState | null;
  readonly legacySymlinkTarget: string | null;
  readonly storePath: string | null;
}

const EMPTY_STATE: ConfigStatusState = {
  dirty: [],
  devMode: null,
  legacySymlinkTarget: null,
  storePath: null,
};

export const configStatusAtom = Atom.make<ConfigStatusState>(EMPTY_STATE).pipe(Atom.keepAlive);
export const configDirtyEntriesAtom = Atom.readable((get) => get(configStatusAtom).dirty);
export const configDirtyAtom = Atom.readable((get) => get(configStatusAtom).dirty.length > 0);
export const configDirtyCountAtom = Atom.readable((get) => get(configStatusAtom).dirty.length);
export const configHasCriticalAtom = Atom.readable((get) =>
  get(configStatusAtom).dirty.some((e) => e.status === "conflict" || e.status === "deleted"),
);
export const configHasOutdatedAtom = Atom.readable((get) =>
  get(configStatusAtom).dirty.some((e) => e.status === "outdated"),
);

export function statusBadge(status: EntryStatus): string {
  switch (status) {
    case "modified":
      return "M";
    case "conflict":
      return "C";
    case "deleted":
      return "D";
    case "outdated":
      return "U";
    case "untracked":
      return "?";
    case "clean":
      return " ";
  }
}

export function statusDescription(entry: ConfigEntry): string {
  switch (entry.status) {
    case "modified":
      return entry.isDirectory ? "Modified (target is a directory)" : "Modified locally";
    case "conflict":
      return "Conflict (modified locally + upstream Nix update)";
    case "deleted":
      return "Deleted from ~/.config";
    case "outdated":
      return "Outdated (run sync)";
    case "untracked":
      return "Untracked file in managed directory";
    case "clean":
      return "Clean";
  }
}

function stateSignature(state: ConfigStatusState): string {
  const entries = state.dirty.map((e) => `${e.status}:${e.path}:${e.currentHash ?? ""}`).join("\n");
  return `${state.storePath ?? ""}|${state.devMode?.pid ?? ""}|${state.legacySymlinkTarget ?? ""}|${entries}`;
}

function dirInode(path: string): number | null {
  try {
    const st = statSync(path);
    return st.isDirectory() ? st.ino : null;
  } catch {
    return null;
  }
}

const COALESCE_MS = 50;

let lastSignature = stateSignature(EMPTY_STATE);
let lastManifest: Manifest | null = null;
let topLevelManaged = new Set<string>();
let started = false;
let coalesceTimer: ReturnType<typeof setTimeout> | null = null;
let retriedError = false;
const watchers = new Map<string, FSWatcher>();

function setStateIfChanged(next: ConfigStatusState): void {
  const sig = stateSignature(next);
  if (sig === lastSignature) return;
  lastSignature = sig;
  registry.set(configStatusAtom, next);
}

function closeWatcher(key: string): void {
  const watcher = watchers.get(key);
  if (!watcher) return;
  watchers.delete(key);
  try {
    watcher.close();
  } catch {}
}

function clearWatchers(): void {
  for (const key of [...watchers.keys()]) closeWatcher(key);
}

function scheduleRecompute(resetRetry = true): void {
  if (!started) return;
  if (resetRetry) retriedError = false;
  if (coalesceTimer !== null) clearTimeout(coalesceTimer);
  coalesceTimer = setTimeout(() => {
    coalesceTimer = null;
    recomputeConfigStatus();
  }, COALESCE_MS);
}

function attachWatcher(key: string, create: () => FSWatcher): void {
  if (watchers.has(key)) return;
  try {
    const watcher = create();
    watcher.on("error", () => {
      closeWatcher(key);
      scheduleRecompute();
    });
    watchers.set(key, watcher);
  } catch {
    // Directory vanished mid-setup; parent watcher will fire if/when recreated.
  }
}

function syncWatchers(manifest: Manifest | null): void {
  if (!started) return;
  const configHome = getConfigHome();
  const stateDir = getStateDir();

  const desired = new Map<string, () => FSWatcher>();

  const stateIno = dirInode(stateDir);
  if (stateIno !== null) {
    desired.set(`state:${stateDir}:${stateIno}`, () => watch(stateDir, () => scheduleRecompute()));
  } else {
    const stateParent = dirname(stateDir);
    const parentIno = dirInode(stateParent);
    const stateName = basename(stateDir);
    if (parentIno !== null) {
      desired.set(`state-parent:${stateParent}:${parentIno}`, () =>
        watch(stateParent, (_event, filename) => {
          if (!filename || String(filename) === stateName) scheduleRecompute();
        }),
      );
    }
  }

  const rootIno = dirInode(configHome);
  if (rootIno !== null) {
    desired.set(`root:${configHome}:${rootIno}`, () =>
      watch(configHome, (_event, filename) => {
        if (!filename || topLevelManaged.size === 0 || topLevelManaged.has(String(filename))) {
          scheduleRecompute();
        }
      }),
    );
  }

  if (manifest) {
    for (const dir of manifest.dirs) {
      const full = join(configHome, dir);
      const ino = dirInode(full);
      if (ino === null) continue;
      desired.set(`dir:${dir}:${ino}`, () =>
        watch(full, { recursive: true }, (_event, filename) => {
          if (filename && lastManifest) {
            const rel = `${dir}/${String(filename).split("\\").join("/")}`;
            if (isIgnoredUntracked(rel, lastManifest.untrackedIgnore)) return;
          }
          scheduleRecompute();
        }),
      );
    }
  }

  for (const key of [...watchers.keys()]) {
    if (!desired.has(key)) closeWatcher(key);
  }

  const nextTopLevel = new Set<string>();
  if (manifest) {
    for (const rel of Object.keys(manifest.files)) {
      if (!rel.includes("/")) nextTopLevel.add(rel);
    }
    for (const dir of manifest.dirs) nextTopLevel.add(dir);
  }
  topLevelManaged = nextTopLevel;

  for (const [key, create] of desired) attachWatcher(key, create);
}

function recomputeConfigStatus(): void {
  const manifestPath = join(getNixCurrentDir(), "manifest.json");
  if (!existsSync(manifestPath)) {
    retriedError = false;
    lastManifest = null;
    setStateIfChanged(EMPTY_STATE);
    syncWatchers(null);
    return;
  }

  try {
    const report = inspectStatus();
    retriedError = false;
    lastManifest = report.manifest;
    const dirty = report.entries.filter((e) => e.status !== "clean");
    setStateIfChanged({
      dirty,
      devMode: report.devMode,
      legacySymlinkTarget: report.legacySymlinkTarget,
      storePath: report.manifest.storePath,
    });
    syncWatchers(report.manifest);
  } catch {
    // Ensure stateDir/configHome watchers stay attached even if startup inspectStatus() fails.
    syncWatchers(lastManifest);
    // Allow a single retry for transient ENOENT during atomic file replacement.
    if (started && !retriedError) {
      retriedError = true;
      scheduleRecompute(false);
    }
  }
}

export function startConfigWatcher(): void {
  if (started) return;
  started = true;
  recomputeConfigStatus();
}

export function stopConfigWatcher(): void {
  if (!started) return;
  started = false;
  retriedError = false;
  if (coalesceTimer !== null) {
    clearTimeout(coalesceTimer);
    coalesceTimer = null;
  }
  clearWatchers();
}

export function openConfigCommand(subcmd: "diff" | "pull" | "reset"): void {
  const script = `dev config ${subcmd}; printf '\\nPress Enter to close...'; read -r _`;
  spawnDetached(["xdg-terminal-exec", "--", "sh", "-c", script]);
}

let syncInFlight = false;

export async function runConfigSync(): Promise<void> {
  if (syncInFlight) return;
  syncInFlight = true;
  try {
    await execCommand(["xdg-config-sync"]);
  } catch (err) {
    console.error("xdg-config-sync failed:", err);
  } finally {
    syncInFlight = false;
  }
}
