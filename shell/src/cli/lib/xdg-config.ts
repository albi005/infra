import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmdirSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, relative, resolve } from "node:path";
import { Schema } from "effect";

export const ManifestFileSchema = Schema.Struct({
  sha256: Schema.String,
  executable: Schema.Boolean,
});

export const ManifestSchema = Schema.Struct({
  version: Schema.Number,
  storePath: Schema.String,
  files: Schema.Record(Schema.String, ManifestFileSchema),
  dirs: Schema.Array(Schema.String),
  untrackedIgnore: Schema.Array(Schema.String),
});

export type Manifest = Schema.Schema.Type<typeof ManifestSchema>;

export const AppliedFileSchema = Schema.Struct({
  sha256: Schema.String,
});

export const AppliedSchema = Schema.Struct({
  version: Schema.Number,
  files: Schema.Record(Schema.String, AppliedFileSchema),
});

export type AppliedState = Schema.Schema.Type<typeof AppliedSchema>;

export const DevModeSchema = Schema.Struct({
  pid: Schema.Number,
  repoXdgDir: Schema.String,
  startedAt: Schema.String,
  touchedFiles: Schema.Array(Schema.String),
});

export type DevModeState = Schema.Schema.Type<typeof DevModeSchema>;

export type EntryStatus = "clean" | "modified" | "conflict" | "outdated" | "deleted" | "untracked";

export type ConfigEntry = {
  readonly path: string;
  readonly status: EntryStatus;
  readonly desiredHash?: string;
  readonly baseHash?: string;
  readonly currentHash?: string;
  readonly executable?: boolean;
  readonly isDirectory?: boolean;
};

export type XdgStatusReport = {
  readonly configHome: string;
  readonly stateDir: string;
  readonly nixCurrentDir: string;
  readonly legacySymlinkTarget: string | null;
  readonly manifest: Manifest;
  readonly applied: AppliedState;
  readonly devMode: DevModeState | null;
  readonly entries: Array<ConfigEntry>;
};

const decodeManifest = Schema.decodeUnknownSync(ManifestSchema);
const decodeApplied = Schema.decodeUnknownSync(AppliedSchema);
const decodeDevMode = Schema.decodeUnknownSync(DevModeSchema);

export const getConfigHome = (): string =>
  resolve(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"));

export const getStateDir = (): string =>
  join(resolve(process.env.XDG_STATE_HOME || join(homedir(), ".local", "state")), "xdg-config");

export const getNixCurrentDir = (): string => join(getStateDir(), "nix-current");

export const getAppliedPath = (): string => join(getStateDir(), "applied.json");

export const getDevModePath = (): string => join(getStateDir(), "dev-mode.json");

export const resolveRepoXdgDir = (overrideDir?: string): string => {
  const fromRootOrDir = (pathStr: string): string => {
    const abs = resolve(pathStr);
    const nested = join(abs, "xdg-config-home");
    if (existsSync(nested) && lstatSync(nested).isDirectory()) {
      return nested;
    }
    return abs;
  };

  if (overrideDir) {
    return fromRootOrDir(overrideDir);
  }

  if (process.env.INFRA_DIR) {
    return fromRootOrDir(process.env.INFRA_DIR);
  }

  let cur = resolve(process.cwd());
  while (true) {
    const candidate = join(cur, "xdg-config-home");
    if (existsSync(candidate) && existsSync(join(cur, "flake.nix")) && lstatSync(candidate).isDirectory()) {
      return candidate;
    }
    const parent = dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }

  return join(homedir(), "src", "infra", "xdg-config-home");
};

export const isPidAlive = (pid: number): boolean => {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException)?.code === "EPERM";
  }
};

export const lexistsSync = (filePath: string): boolean => {
  try {
    lstatSync(filePath);
    return true;
  } catch {
    return false;
  }
};

export const isDirectorySync = (filePath: string): boolean => {
  try {
    return statSync(filePath).isDirectory();
  } catch {
    return false;
  }
};

export const sha256FileSync = (filePath: string): string => {
  const bytes = readFileSync(filePath);
  return new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
};

export const atomicWriteBytes = (dst: string, bytes: Uint8Array, executable: boolean): void => {
  const parent = dirname(dst);
  mkdirSync(parent, { recursive: true });
  const tmp = join(parent, `.${basename(dst)}.${process.pid}.${Date.now()}.tmp`);
  try {
    writeFileSync(tmp, bytes);
    chmodSync(tmp, executable ? 0o755 : 0o644);
    renameSync(tmp, dst);
  } catch (err) {
    try {
      unlinkSync(tmp);
    } catch {
      // ignore cleanup error
    }
    throw err;
  }
};

export const atomicCopyFile = (src: string, dst: string, executable?: boolean): string => {
  const bytes = readFileSync(src);
  const execBit = executable ?? Boolean(statSync(src).mode & 0o111);
  atomicWriteBytes(dst, bytes, execBit);
  return new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
};

export const writeJsonAtomic = (dst: string, value: unknown): void => {
  const data = new TextEncoder().encode(`${JSON.stringify(value, null, 2)}\n`);
  atomicWriteBytes(dst, data, false);
};

export const pruneEmptyParents = (filePath: string, stopAt: string): void => {
  const stop = resolve(stopAt);
  let cur = resolve(dirname(filePath));
  while (cur !== stop && cur.startsWith(`${stop}/`)) {
    try {
      rmdirSync(cur);
    } catch {
      break;
    }
    cur = dirname(cur);
  }
};

export const readManifest = (): Manifest => {
  const manifestPath = join(getNixCurrentDir(), "manifest.json");
  if (!existsSync(manifestPath)) {
    throw new Error(
      `Nix xdg-config manifest not found at ${manifestPath}.\nRun \`nh os switch\` or \`comin fetch\` first to activate modules/xdg-config.nix.`,
    );
  }
  return decodeManifest(JSON.parse(readFileSync(manifestPath, "utf-8")));
};

export const readAppliedState = (): AppliedState => {
  const appliedPath = getAppliedPath();
  if (!existsSync(appliedPath)) {
    return { version: 1, files: {} };
  }
  try {
    return decodeApplied(JSON.parse(readFileSync(appliedPath, "utf-8")));
  } catch {
    return { version: 1, files: {} };
  }
};

export const saveAppliedState = (files: Record<string, { readonly sha256: string }>): void => {
  const sorted: Record<string, { readonly sha256: string }> = {};
  for (const key of Object.keys(files).sort()) {
    sorted[key] = files[key]!;
  }
  writeJsonAtomic(getAppliedPath(), { version: 1, files: sorted });
};

export const readActiveDevMode = (): DevModeState | null => {
  const devPath = getDevModePath();
  if (!existsSync(devPath)) return null;
  try {
    const parsed = decodeDevMode(JSON.parse(readFileSync(devPath, "utf-8")));
    if (isPidAlive(parsed.pid)) return parsed;
  } catch {
    // treat malformed state as stale
  }
  try {
    unlinkSync(devPath);
  } catch {
    // ignore
  }
  return null;
};

export const isIgnoredUntracked = (relPath: string, ignorePatterns: ReadonlyArray<string>): boolean => {
  for (const pat of ignorePatterns) {
    const normalized = pat.replace(/\/+$/, "");
    if (relPath === normalized || relPath.startsWith(`${normalized}/`)) {
      return true;
    }
  }
  return false;
};

const isNixStoreSymlink = (fullPath: string): boolean => {
  try {
    const st = lstatSync(fullPath);
    if (!st.isSymbolicLink()) return false;
    return readlinkSync(fullPath).startsWith("/nix/store/");
  } catch {
    return false;
  }
};

export const listFilesRecursive = (
  dir: string,
  rootDir: string = dir,
  options?: { readonly ignoreNixSymlinks?: boolean; readonly ignorePatterns?: ReadonlyArray<string> },
): Array<string> => {
  if (!existsSync(dir)) return [];
  const results: Array<string> = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    const rel = relative(rootDir, full).split("\\").join("/");
    if (rel === ".gitignore") continue;
    if (options?.ignorePatterns && isIgnoredUntracked(rel, options.ignorePatterns)) continue;
    if (options?.ignoreNixSymlinks && isNixStoreSymlink(full)) continue;

    if (entry.isDirectory()) {
      results.push(...listFilesRecursive(full, rootDir, options));
    } else if (entry.isFile() || entry.isSymbolicLink()) {
      results.push(rel);
    }
  }
  return results.sort();
};

export const inspectStatus = (): XdgStatusReport => {
  const configHome = getConfigHome();
  const stateDir = getStateDir();
  const nixCurrentDir = getNixCurrentDir();

  let legacySymlinkTarget: string | null = null;
  try {
    if (lstatSync(configHome).isSymbolicLink()) {
      const resolved = realpathSync(configHome);
      if (basename(resolved) === "xdg-config-home") {
        legacySymlinkTarget = resolved;
      }
    }
  } catch {
    // ignore
  }

  const manifest = readManifest();
  const applied = readAppliedState();
  const devMode = readActiveDevMode();
  const entries: Array<ConfigEntry> = [];

  for (const rel of Object.keys(manifest.files).sort()) {
    const meta = manifest.files[rel]!;
    const desiredHash = meta.sha256;
    const baseHash = applied.files[rel]?.sha256;
    const target = join(configHome, rel);

    if (!existsSync(target)) {
      entries.push({
        path: rel,
        status: "deleted",
        desiredHash,
        baseHash,
        executable: meta.executable,
      });
      continue;
    }

    if (isDirectorySync(target)) {
      entries.push({
        path: rel,
        status: "modified",
        desiredHash,
        baseHash,
        executable: meta.executable,
        isDirectory: true,
      });
      continue;
    }

    const currentHash = sha256FileSync(target);
    let status: EntryStatus;
    if (currentHash === desiredHash) {
      status = "clean";
    } else if (baseHash && currentHash === baseHash) {
      status = "outdated";
    } else if (baseHash && baseHash !== desiredHash) {
      status = "conflict";
    } else {
      status = "modified";
    }

    entries.push({
      path: rel,
      status,
      desiredHash,
      baseHash,
      currentHash,
      executable: meta.executable,
    });
  }

  for (const dir of manifest.dirs) {
    const dirPath = join(configHome, dir);
    if (!existsSync(dirPath)) continue;
    const files = listFilesRecursive(dirPath, configHome, {
      ignoreNixSymlinks: true,
      ignorePatterns: manifest.untrackedIgnore,
    });
    for (const rel of files) {
      if (rel in manifest.files) continue;
      entries.push({
        path: rel,
        status: "untracked",
      });
    }
  }

  return {
    configHome,
    stateDir,
    nixCurrentDir,
    legacySymlinkTarget,
    manifest,
    applied,
    devMode,
    entries,
  };
};

export const normalizeRelPath = (input: string, configHome: string, repoXdgDir?: string | null): string => {
  const trimmed = input.trim();
  const normalizedConfigHome = resolve(configHome);
  if (trimmed.startsWith(`${normalizedConfigHome}/`)) {
    return trimmed.slice(normalizedConfigHome.length + 1);
  }
  if (repoXdgDir) {
    const normalizedRepoDir = resolve(repoXdgDir);
    if (trimmed.startsWith(`${normalizedRepoDir}/`)) {
      return trimmed.slice(normalizedRepoDir.length + 1);
    }
  }
  return trimmed.replace(/^\.?\//, "").replace(/^xdg-config-home\//, "");
};
