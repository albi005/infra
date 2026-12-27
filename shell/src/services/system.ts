import * as GLib from "@gtkx/gi/glib";
import { Atom } from "effect/reactivity";
import { registry } from "../ui/runtime.ts";

export const RUNTIME_DIR =
  process.env.XDG_RUNTIME_DIR || `/run/user/${process.getuid?.() ?? 1000}`;

/**
 * Strip desktop-shell wrapper env vars (`LD_PRELOAD`, wrapper `LD_LIBRARY_PATH`)
 * so child apps launched from the bar/menu use their own Nix libraries cleanly.
 */
export function cleanChildEnv(): Record<string, string | undefined> {
  const env: Record<string, string | undefined> = { ...process.env };
  delete env.LD_PRELOAD;
  if (env._SHELL_ORIG_LD_LIBRARY_PATH !== undefined) {
    if (env._SHELL_ORIG_LD_LIBRARY_PATH) {
      env.LD_LIBRARY_PATH = env._SHELL_ORIG_LD_LIBRARY_PATH;
    } else {
      delete env.LD_LIBRARY_PATH;
    }
    delete env._SHELL_ORIG_LD_LIBRARY_PATH;
  } else {
    delete env.LD_LIBRARY_PATH;
  }
  return env;
}

export async function execCommand(argv: readonly string[]): Promise<string> {
  const proc = Bun.spawn([...argv], {
    env: cleanChildEnv(),
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  if (exitCode !== 0) {
    throw new Error(`${argv.join(" ")} exited with ${exitCode}: ${stderr.trim()}`);
  }
  return stdout.trimEnd();
}

export function spawnDetached(argv: readonly string[]): void {
  const proc = Bun.spawn([...argv], {
    env: cleanChildEnv(),
    stdout: "ignore",
    stderr: "ignore",
    stdin: "ignore",
  });
  proc.unref();
}

// ---------------------------------------------------------------------------
// Clock (Hungarian format: `2026. 12. 27., v., 21:20 CET`)
// ---------------------------------------------------------------------------

const HU_DAYS = ["v.", "h.", "k.", "sze.", "cs.", "p.", "szo."] as const;

function formatHungarianClock(): string {
  const dt = GLib.DateTime.newNowLocal();
  if (!dt) return "";
  const datePart = dt.format("%Y. %m. %d.") ?? "";
  const dayAbbr = HU_DAYS[dt.getDayOfWeek() % 7] ?? "";
  const timePart = dt.format("%H:%M %Z") ?? "";
  return `${datePart}, ${dayAbbr}, ${timePart}`;
}

export const clockAtom = Atom.readable((get) => {
  const timer = setInterval(() => {
    get.setSelf(formatHungarianClock());
  }, 1000);
  get.addFinalizer(() => clearInterval(timer));
  return formatHungarianClock();
});

// ---------------------------------------------------------------------------
// Night Light & Brightness
// ---------------------------------------------------------------------------

export const nightlightStatusAtom = Atom.make("off").pipe(Atom.keepAlive);

export async function refreshNightlight(): Promise<void> {
  try {
    const out = await execCommand(["nightlight", "status"]);
    registry.set(nightlightStatusAtom, out.trim() || "off");
  } catch {
    registry.set(nightlightStatusAtom, "off");
  }
}

export async function toggleNightlight(): Promise<void> {
  try {
    await execCommand(["nightlight", "toggle"]);
  } catch {
    // Ignored; status refresh below reflects actual daemon state
  }
  await refreshNightlight();
}

export async function cycleNightlight(): Promise<void> {
  try {
    await execCommand(["nightlight", "cycle"]);
  } catch {
    // Ignored; status refresh below reflects actual daemon state
  }
  await refreshNightlight();
}

export async function readBrightnessPercent(): Promise<number | null> {
  try {
    const out = await execCommand(["brightnessctl", "-m"]);
    const parts = out.trim().split(",");
    const pctStr = (parts[3] ?? "").replace("%", "");
    const pct = Number.parseInt(pctStr, 10);
    return Number.isFinite(pct) ? Math.max(0, Math.min(100, pct)) : 0;
  } catch {
    return null;
  }
}
