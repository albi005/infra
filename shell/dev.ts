import { watch } from "node:fs"
import { resolve } from "node:path"

const root = import.meta.dir
const srcDir = resolve(root, "src")
const runtimeDir = process.env.XDG_RUNTIME_DIR || `/run/user/${process.getuid?.() ?? 1000}`
const outJs = `${runtimeDir}/desktop-shell-dev.js`
const outCss = `${runtimeDir}/desktop-shell-dev.css`

const gjsBin = Bun.which("desktop-shell-gjs")
if (!gjsBin) {
  console.error("bun dev: 'desktop-shell-gjs' not found in PATH. Run `nh os test .` first.")
  process.exit(1)
}

const sassBin = Bun.which("sass")
const ctlBin = Bun.which("desktop-shell-ctl")

let wasSystemdActive = false
let child: Bun.Subprocess | null = null
let shuttingDown = false

function log(msg: string) {
  const ts = new Date().toTimeString().slice(0, 8)
  console.log(`\x1b[90m[${ts}]\x1b[0m ${msg}`)
}

function compileCss(): boolean {
  if (!sassBin) {
    console.error("bun dev: 'sass' (dart-sass) not found in PATH")
    return false
  }
  const t0 = performance.now()
  const res = Bun.spawnSync([sassBin, "--no-source-map", resolve(srcDir, "style.scss"), outCss], {
    stdout: "pipe",
    stderr: "pipe",
  })
  if (res.exitCode !== 0) {
    console.error(`\x1b[31mCSS error:\x1b[0m\n${res.stderr.toString()}`)
    return false
  }
  log(`\x1b[36mCSS compiled\x1b[0m (${Math.round(performance.now() - t0)} ms)`)
  return true
}

async function bundleJs(): Promise<boolean> {
  const t0 = performance.now()
  const result = await Bun.build({
    entrypoints: [resolve(srcDir, "app.tsx")],
    outdir: runtimeDir,
    naming: "desktop-shell-dev.js",
    target: "browser",
    format: "esm",
    external: ["gi://*", "system", "console", "gettext"],
    sourcemap: "none",
  })
  if (!result.success) {
    console.error("\x1b[31mBundle error:\x1b[0m")
    for (const m of result.logs) console.error(m)
    return false
  }
  log(`\x1b[32mBundled TSX\x1b[0m (${Math.round(performance.now() - t0)} ms)`)
  return true
}

async function stopChild() {
  if (!child) return
  const proc = child
  child = null
  proc.kill("SIGTERM")
  await Promise.race([proc.exited, Bun.sleep(1000)])
  if (proc.exitCode === null) {
    proc.kill("SIGKILL")
    await proc.exited
  }
}

async function startChild() {
  await stopChild()
  if (shuttingDown) return
  child = Bun.spawn([gjsBin!, "-m", outJs], {
    cwd: root,
    env: {
      ...process.env,
      SHELL_CSS: outCss,
      GSK_RENDERER: process.env.GSK_RENDERER || "cairo",
    },
    stdout: "inherit",
    stderr: "inherit",
  })
}

async function reloadCssLive() {
  if (!compileCss()) return
  if (ctlBin && child && child.exitCode === null) {
    const res = Bun.spawnSync([ctlBin, `reload-css ${outCss}`], { stdout: "pipe", stderr: "pipe" })
    if (res.exitCode === 0) {
      log(`\x1b[35mHot-reloaded CSS live\x1b[0m (no restart)`)
      return
    }
  }
  await startChild()
}

async function fullReload() {
  const okCss = compileCss()
  const okJs = await bundleJs()
  if (okCss && okJs) {
    await startChild()
    log(`\x1b[34mReloaded dev shell\x1b[0m`)
  }
}

async function cleanup() {
  if (shuttingDown) return
  shuttingDown = true
  log("Stopping dev shell...")
  await stopChild()
  if (wasSystemdActive) {
    log("Restoring Nix-managed desktop-shell.service...")
    Bun.spawnSync(["systemctl", "--user", "start", "desktop-shell.service"], {
      stdout: "inherit",
      stderr: "inherit",
    })
  }
  process.exit(0)
}

process.on("SIGINT", () => void cleanup())
process.on("SIGTERM", () => void cleanup())

// Hand off cleanly from the Nix-managed systemd service
const activeCheck = Bun.spawnSync(["systemctl", "--user", "is-active", "desktop-shell.service"], {
  stdout: "pipe",
  stderr: "pipe",
})
wasSystemdActive = activeCheck.exitCode === 0
if (wasSystemdActive) {
  log("Pausing Nix-managed desktop-shell.service...")
  Bun.spawnSync(["systemctl", "--user", "stop", "desktop-shell.service"])
}

await fullReload()

let timer: ReturnType<typeof setTimeout> | null = null
let pendingKind: "css" | "js" | null = null

watch(srcDir, { recursive: true }, (_event, filename) => {
  if (!filename) return
  const isCss = filename.endsWith(".scss") || filename.endsWith(".css")
  const isCode = filename.endsWith(".ts") || filename.endsWith(".tsx")
  if (!isCss && !isCode) return

  // Code changes supersede CSS-only reloads within the debounce window
  pendingKind = pendingKind === "js" || isCode ? "js" : "css"
  if (timer) clearTimeout(timer)
  timer = setTimeout(() => {
    const kind = pendingKind
    pendingKind = null
    timer = null
    if (kind === "css") void reloadCssLive()
    else if (kind === "js") void fullReload()
  }, 60)
})

log(`Watching \x1b[1mshell/src/\x1b[0m — CSS hot-reloads live, TSX auto-rebuilds. Press Ctrl+C to restore systemd service.`)
