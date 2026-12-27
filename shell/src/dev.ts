import { watch } from "node:fs";
import { resolve } from "node:path";
import { SOCKET_PATH } from "./services/ipc.ts";
import { RUNTIME_DIR } from "./services/system.ts";

const root = resolve(import.meta.dir, "..");
const srcDir = import.meta.dir;
const outCss = `${RUNTIME_DIR}/desktop-shell-dev.css`;

const sassBin = Bun.which("sass");
if (!sassBin) {
  console.error("bun dev: 'sass' (dart-sass) not found in PATH. Enter `nix develop .#shell` first.");
  process.exit(1);
}

const shellLdLibraryPath = process.env.SHELL_LD_LIBRARY_PATH;
const shellLdPreload = process.env.SHELL_LD_PRELOAD;
if (!shellLdLibraryPath || !shellLdPreload) {
  console.error(
    "bun dev: SHELL_LD_LIBRARY_PATH / SHELL_LD_PRELOAD not set. Run `nix develop .#shell` first.",
  );
  process.exit(1);
}

let wasSystemdActive = false;
let child: Bun.Subprocess | null = null;
let shuttingDown = false;

function log(msg: string) {
  const ts = new Date().toTimeString().slice(0, 8);
  console.log(`\x1b[90m[${ts}]\x1b[0m ${msg}`);
}

function compileCss(): boolean {
  const t0 = performance.now();
  const res = Bun.spawnSync(
    [sassBin!, "--no-source-map", resolve(srcDir, "style.scss"), outCss],
    { stdout: "pipe", stderr: "pipe" },
  );
  if (res.exitCode !== 0) {
    console.error(`\x1b[31mCSS error:\x1b[0m\n${res.stderr.toString()}`);
    return false;
  }
  log(`\x1b[36mCSS compiled\x1b[0m (${Math.round(performance.now() - t0)} ms)`);
  return true;
}

async function sendIpc(cmd: string): Promise<string | null> {
  try {
    return await new Promise<string | null>((resolvePromise) => {
      let reply = "";
      let settled = false;
      const done = (val: string | null) => {
        if (settled) return;
        settled = true;
        resolvePromise(val);
      };
      const timer = setTimeout(() => done(null), 1500);
      void Bun.connect({
        unix: SOCKET_PATH,
        socket: {
          open(sock) {
            sock.write(`${cmd}\n`);
            sock.flush();
          },
          data(_sock, data) {
            reply += new TextDecoder().decode(data);
          },
          close() {
            clearTimeout(timer);
            done(reply.trim());
          },
          error() {
            clearTimeout(timer);
            done(null);
          },
          connectError() {
            clearTimeout(timer);
            done(null);
          },
        },
      }).catch(() => {
        clearTimeout(timer);
        done(null);
      });
    });
  } catch {
    return null;
  }
}

async function stopChild() {
  if (!child) return;
  const proc = child;
  child = null;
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

async function reloadCssLive() {
  if (!compileCss()) return;
  if (child && child.exitCode === null) {
    const reply = await sendIpc(`reload-css ${outCss}`);
    if (reply === "reloaded css") {
      log("\x1b[35mHot-reloaded CSS live\x1b[0m (no restart)");
      return;
    }
  }
  await startChild();
}

async function fullReload() {
  if (!compileCss()) return;
  await startChild();
  log("\x1b[34mReloaded dev shell\x1b[0m");
}

// Serialize reloads so overlapping edits never orphan a child desktop-shell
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
        if (next === "css") await reloadCssLive();
        else await fullReload();
      }
    } finally {
      reloadInFlight = false;
    }
  })();
}

async function cleanup() {
  if (shuttingDown) return;
  shuttingDown = true;
  log("Stopping dev shell...");
  await stopChild();
  if (wasSystemdActive) {
    log("Restoring Nix-managed desktop-shell.service...");
    Bun.spawnSync(["systemctl", "--user", "start", "desktop-shell.service"], {
      stdout: "inherit",
      stderr: "inherit",
    });
  }
  process.exit(0);
}

process.on("SIGINT", () => void cleanup());
process.on("SIGTERM", () => void cleanup());

async function stopSystemdService() {
  const proc = Bun.spawn(["systemctl", "--user", "stop", "desktop-shell.service"], {
    stdout: "inherit",
    stderr: "inherit",
  });
  await proc.exited;
}

const activeCheck = Bun.spawnSync(["systemctl", "--user", "is-active", "desktop-shell.service"], {
  stdout: "pipe",
  stderr: "pipe",
});
wasSystemdActive = activeCheck.exitCode === 0;
if (wasSystemdActive) {
  log("Pausing Nix-managed desktop-shell.service...");
  await stopSystemdService();
}

if (shuttingDown) process.exit(0);

await fullReload();

let timer: ReturnType<typeof setTimeout> | null = null;
let pendingKind: "css" | "ts" | null = null;

watch(srcDir, { recursive: true }, (_event, filename) => {
  if (!filename) return;
  if (filename.startsWith("cli/") || filename === "cli.ts" || filename === "dev.ts") return;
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

log(
  "Watching \x1b[1mshell/src/\x1b[0m — CSS hot-reloads live, TS/TSX auto-restarts Bun directly. Press Ctrl+C to restore systemd service.",
);
