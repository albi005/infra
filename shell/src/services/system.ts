import * as GLib from "@gtkx/gi/glib";
import { Atom } from "effect/reactivity";
import { registry } from "../ui/runtime.ts";

export const RUNTIME_DIR =
  process.env.XDG_RUNTIME_DIR || `/run/user/${process.getuid?.() ?? 1000}`;

/** Strip desktop-shell wrapper env vars so child apps use their own Nix libraries. */
export function cleanChildEnv(): Record<string, string | undefined> {
  const env: Record<string, string | undefined> = { ...process.env };
  delete env.LD_PRELOAD;
  if (env._SHELL_ORIG_LD_LIBRARY_PATH) env.LD_LIBRARY_PATH = env._SHELL_ORIG_LD_LIBRARY_PATH;
  else delete env.LD_LIBRARY_PATH;
  delete env._SHELL_ORIG_LD_LIBRARY_PATH;
  return env;
}

export async function execCommand(argv: readonly string[]): Promise<string> {
  const proc = Bun.spawn([...argv], { env: cleanChildEnv(), stdout: "pipe", stderr: "pipe" });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  if (exitCode !== 0) throw new Error(`${argv.join(" ")} exited with ${exitCode}: ${stderr.trim()}`);
  return stdout.trimEnd();
}

export function spawnDetached(argv: readonly string[]): void {
  Bun.spawn([...argv], { env: cleanChildEnv(), stdout: "ignore", stderr: "ignore", stdin: "ignore" }).unref();
}

// Hungarian clock: `2026. 12. 27., v., 21:20 CET`
const HU_DAYS = ["v.", "h.", "k.", "sze.", "cs.", "p.", "szo."] as const;

function formatHungarianClock(): string {
  const dt = GLib.DateTime.newNowLocal();
  if (!dt) return "";
  return `${dt.format("%Y. %m. %d.") ?? ""}, ${HU_DAYS[dt.getDayOfWeek() % 7] ?? ""}, ${dt.format("%H:%M %Z") ?? ""}`;
}

export const clockAtom = Atom.readable((get) => {
  const timer = setInterval(() => get.setSelf(formatHungarianClock()), 1000);
  get.addFinalizer(() => clearInterval(timer));
  return formatHungarianClock();
});

// Night Light & Brightness
export const nightlightStatusAtom = Atom.make("off").pipe(Atom.keepAlive);

export async function refreshNightlight(): Promise<void> {
  try {
    registry.set(nightlightStatusAtom, (await execCommand(["nightlight", "status"])).trim() || "off");
  } catch {
    registry.set(nightlightStatusAtom, "off");
  }
}

async function runNightlight(action: "toggle" | "cycle"): Promise<void> {
  try {
    await execCommand(["nightlight", action]);
  } catch {}
  await refreshNightlight();
}

export const toggleNightlight = () => runNightlight("toggle");
export const cycleNightlight = () => runNightlight("cycle");

export async function readBrightnessPercent(): Promise<number | null> {
  try {
    const pct = Number.parseInt(((await execCommand(["brightnessctl", "-m"])).trim().split(",")[3] ?? "").replace("%", ""), 10);
    return Number.isFinite(pct) ? Math.max(0, Math.min(100, pct)) : 0;
  } catch {
    return null;
  }
}
