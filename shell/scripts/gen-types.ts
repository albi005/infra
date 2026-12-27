import { existsSync } from "node:fs"
import { resolve } from "node:path"

const root = resolve(import.meta.dir, "..")

function getGirDirs(): string[] {
  const dirs = new Set<string>()

  // Prefer the Nix-wrapped desktop-shell-gjs helper (exposes exact Astal + GTK4 .gir dirs)
  const helper = Bun.which("desktop-shell-gjs")
  if (helper) {
    const proc = Bun.spawnSync([helper, "--gir-dirs"], { stdout: "pipe", stderr: "pipe" })
    if (proc.exitCode === 0) {
      for (const dir of proc.stdout.toString().trim().split(":")) {
        if (dir && existsSync(dir)) dirs.add(dir)
      }
    }
  }

  for (const envVar of ["EXTRA_GIR_DIRS", "XDG_DATA_DIRS"]) {
    const raw = process.env[envVar]
    if (!raw) continue
    for (const base of raw.split(":")) {
      const candidate = base.endsWith("gir-1.0") ? base : `${base}/gir-1.0`
      if (existsSync(candidate)) dirs.add(candidate)
    }
  }

  if (existsSync("/usr/share/gir-1.0")) dirs.add("/usr/share/gir-1.0")
  return [...dirs]
}

const girDirs = getGirDirs()
if (girDirs.length === 0) {
  console.warn(
    "gen-types: no GIR directories found yet (run `nh os test` first so `desktop-shell-gjs` is in PATH, then `bun run types`).",
  )
  process.exit(0)
}

const args = [
  resolve(root, "node_modules/.bin/ts-for-gir"),
  "generate",
  "Astal-4.0",
  "AstalIO-0.1",
  "AstalBattery-0.1",
  "AstalMpris-0.1",
  "AstalNotifd-0.1",
  "AstalTray-0.1",
  "AstalWp-0.1",
  "Gtk-4.0",
  "Gdk-4.0",
  "GLib-2.0",
  "GLibUnix-2.0",
  "Gio-2.0",
  "Pango-1.0",
  "-o",
  resolve(root, "@girs"),
  "--ignoreVersionConflicts",
  ...girDirs.flatMap((d) => ["-g", d]),
]

const res = Bun.spawnSync(args, {
  cwd: root,
  stdout: "inherit",
  stderr: "inherit",
})

if (res.exitCode !== 0) {
  process.exit(res.exitCode ?? 1)
}
