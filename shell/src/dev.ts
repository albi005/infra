import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, watch, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { RUNTIME_DIR, SOCKET_PATH } from "./services/paths.ts";

const root = resolve(import.meta.dir, "../..");
const srcDir = import.meta.dir;
const outCss = `${RUNTIME_DIR}/desktop-shell-dev.css`;

const sassBin = Bun.which("sass");
const shellLdLibraryPath = process.env.SHELL_LD_LIBRARY_PATH;
const shellLdPreload = process.env.SHELL_LD_PRELOAD;
if (!sassBin || !shellLdLibraryPath || !shellLdPreload) {
  console.error("bun dev: enter `nix develop` first (missing sass or SHELL_LD_* env).");
  process.exit(1);
}

const shellGtkxGi = process.env.SHELL_GTKX_GI;
if (shellGtkxGi) {
  const giDir = resolve(root, "node_modules/@gtkx/gi");
  const stampPath = resolve(giDir, ".nix-store-path");
  const currentStamp = existsSync(stampPath) ? readFileSync(stampPath, "utf8").trim() : "";
  if (!existsSync(giDir) || currentStamp !== shellGtkxGi) {
    mkdirSync(resolve(root, "node_modules/@gtkx"), { recursive: true });
    rmSync(giDir, { recursive: true, force: true });
    cpSync(shellGtkxGi, giDir, { recursive: true });
    Bun.spawnSync(["chmod", "-R", "u+w", giDir]);
    writeFileSync(stampPath, `${shellGtkxGi}\n`);
  }
}

let child: Bun.Subprocess | null = null;
let shuttingDown = false;
let stopSystemdPromise: Promise<unknown> | null = null;
let restored = false;

const log = (msg: string) =>
  console.log(`\x1b[90m[${new Date().toTimeString().slice(0, 8)}]\x1b[0m ${msg}`);

function compileCss(): boolean {
  const t0 = performance.now();
  const res = Bun.spawnSync([sassBin!, "--no-source-map", resolve(srcDir, "style.scss"), outCss], {
    stdout: "pipe",
    stderr: "pipe",
  });
  if (res.exitCode !== 0) {
    console.error(`\x1b[31mCSS error:\x1b[0m\n${res.stderr.toString()}`);
    return false;
  }
  log(`\x1b[36mCSS compiled\x1b[0m (${Math.round(performance.now() - t0)} ms)`);
  return true;
}

function sendIpc(cmd: string): Promise<string | null> {
  return new Promise((resolvePromise) => {
    let reply = "";
    let settled = false;
    const done = (val: string | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolvePromise(val);
    };
    const timer = setTimeout(() => done(null), 1500);
    void Bun.connect({
      unix: SOCKET_PATH,
      socket: {
        open: (sock) => {
          sock.write(`${cmd}\n`);
          sock.flush();
        },
        data: (_sock, data) => {
          reply += new TextDecoder().decode(data);
        },
        close: () => done(reply.trim()),
        error: () => done(null),
        connectError: () => done(null),
      },
    }).catch(() => done(null));
  });
}

async function stopChild() {
  const proc = child;
  child = null;
  if (!proc) return;
  proc.kill("SIGTERM");
  await Promise.race([proc.exited, Bun.sleep(1500)]);
  if (proc.exitCode === null) {
    proc.kill("SIGKILL");
    await proc.exited;
  }
}

async function startChild() {
  await stopChild();
  if (shuttingDown) return;
  const origLd = process.env.LD_LIBRARY_PATH ?? "";
  const origXdg = process.env.XDG_DATA_DIRS ?? "/usr/local/share:/usr/share";
  const shellXdg = process.env.SHELL_XDG_DATA_DIRS ?? "";
  child = Bun.spawn(["bun", resolve(srcDir, "shell.ts")], {
    cwd: root,
    env: {
      ...process.env,
      _SHELL_ORIG_LD_LIBRARY_PATH: origLd,
      LD_LIBRARY_PATH: origLd ? `${shellLdLibraryPath}:${origLd}` : shellLdLibraryPath,
      LD_PRELOAD: shellLdPreload,
      XDG_DATA_DIRS: shellXdg ? `${shellXdg}:${origXdg}` : origXdg,
      SHELL_CSS: outCss,
      GSK_RENDERER: process.env.GSK_RENDERER || "cairo",
    },
    stdout: "inherit",
    stderr: "inherit",
  });
}

let reloadInFlight = false;
let queuedReload: "css" | "ts" | null = null;

function enqueueReload(kind: "css" | "ts") {
  queuedReload = queuedReload === "ts" || kind === "ts" ? "ts" : "css";
  if (reloadInFlight) return;
  reloadInFlight = true;
  void (async () => {
    try {
      while (queuedReload && !shuttingDown) {
        const next = queuedReload;
        queuedReload = null;
        if (!compileCss()) continue;
        if (next === "css" && child && child.exitCode === null && (await sendIpc(`reload-css ${outCss}`)) === "reloaded css") {
          log("\x1b[35mHot-reloaded CSS live\x1b[0m (no restart)");
        } else {
          await startChild();
          log("\x1b[34mReloaded dev shell\x1b[0m");
        }
      }
    } finally {
      reloadInFlight = false;
    }
  })();
}

const wasSystemdActive =
  Bun.spawnSync(["systemctl", "--user", "is-active", "desktop-shell.service"]).exitCode === 0;
const shouldRestoreSystemd =
  wasSystemdActive ||
  Bun.spawnSync(["systemctl", "--user", "is-enabled", "desktop-shell.service"]).exitCode === 0;

function restoreSystemd() {
  if (restored || !shouldRestoreSystemd) return;
  restored = true;
  log("Restoring Nix-managed desktop-shell.service...");
  Bun.spawnSync(["systemctl", "--user", "start", "desktop-shell.service"], {
    stdout: "inherit",
    stderr: "inherit",
  });
}

async function cleanup() {
  if (shuttingDown) return;
  shuttingDown = true;
  log("Stopping dev shell...");
  if (stopSystemdPromise) await stopSystemdPromise;
  await stopChild();
  restoreSystemd();
  process.exit(0);
}

process.on("SIGINT", () => void cleanup());
process.on("SIGTERM", () => void cleanup());
process.on("SIGHUP", () => void cleanup());

if (wasSystemdActive) {
  log("Pausing Nix-managed desktop-shell.service...");
  stopSystemdPromise = Bun.spawn(["systemctl", "--user", "stop", "desktop-shell.service"], {
    stdout: "inherit",
    stderr: "inherit",
  }).exited;
  await stopSystemdPromise;
  stopSystemdPromise = null;
}

if (!shuttingDown) {
  if (compileCss()) await startChild();

  let timer: ReturnType<typeof setTimeout> | null = null;
  let pendingKind: "css" | "ts" | null = null;

  watch(srcDir, { recursive: true }, (_event, filename) => {
    if (!filename || filename.startsWith("cli/") || filename === "cli.ts" || filename === "dev.ts") return;
    const isCss = filename.endsWith(".scss") || filename.endsWith(".css");
    const isCode = filename.endsWith(".ts") || filename.endsWith(".tsx");
    if (!isCss && !isCode) return;
    pendingKind = pendingKind === "ts" || isCode ? "ts" : "css";
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      const kind = pendingKind;
      pendingKind = null;
      timer = null;
      if (kind) enqueueReload(kind);
    }, 60);
  });

  log("Watching \x1b[1mshell/src/\x1b[0m — CSS hot-reloads live, TS/TSX auto-restarts Bun. Ctrl+C restores systemd.");
}
