import * as Gio from "@gtkx/gi/gio";
import * as GLib from "@gtkx/gi/glib";
import { Atom } from "effect/reactivity";
import { registry } from "../ui/runtime.ts";

export { RUNTIME_DIR } from "./paths.ts";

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
  let timer: ReturnType<typeof setTimeout> | null = null;
  const scheduleNext = () => {
    if (timer !== null) clearTimeout(timer);
    const msUntilNextMinute = 60_000 - (Date.now() % 60_000) + 50;
    timer = setTimeout(tick, msUntilNextMinute);
  };
  const tick = () => {
    get.setSelf(formatHungarianClock());
    scheduleNext();
  };
  scheduleNext();

  let systemBus: Gio.DBusConnection | null = null;
  let sleepSub = 0;
  try {
    systemBus = Gio.busGetSync(Gio.BusType.SYSTEM, null);
    sleepSub = systemBus.signalSubscribe(
      "org.freedesktop.login1",
      "org.freedesktop.login1.Manager",
      "PrepareForSleep",
      "/org/freedesktop/login1",
      null,
      Gio.DBusSignalFlags.NONE,
      (_conn, _sender, _path, _iface, _signal, params) => {
        const unpacked = params.recursiveUnpack();
        const sleeping = Array.isArray(unpacked) ? unpacked[0] : unpacked;
        if (sleeping === false) tick();
      },
    );
  } catch {}

  get.addFinalizer(() => {
    if (timer !== null) clearTimeout(timer);
    if (systemBus && sleepSub) systemBus.signalUnsubscribe(sleepSub);
  });
  return formatHungarianClock();
});

// Night Light & Brightness
const NIGHTLIGHT_STEPS = ["off", "4800K", "3800K", "2800K"] as const;
export const nightlightStatusAtom = Atom.make("off").pipe(Atom.keepAlive);

export async function refreshNightlight(): Promise<void> {
  try {
    registry.set(nightlightStatusAtom, (await execCommand(["nightlight", "status"])).trim() || "off");
  } catch {
    registry.set(nightlightStatusAtom, "off");
  }
}

let nlRunning = false;
let nlPending: readonly string[] | null = null;

function enqueueNightlight(argv: readonly string[]): void {
  nlPending = argv;
  if (nlRunning) return;
  nlRunning = true;
  void (async () => {
    try {
      while (nlPending) {
        const cmd = nlPending;
        nlPending = null;
        try {
          await execCommand(["nightlight", ...cmd]);
        } catch {}
      }
      await refreshNightlight();
    } finally {
      nlRunning = false;
    }
  })();
}

export const toggleNightlight = () => enqueueNightlight(["toggle"]);

export function stepNightlight(delta: 1 | -1): void {
  const cur = registry.get(nightlightStatusAtom);
  let idx = NIGHTLIGHT_STEPS.indexOf(cur as (typeof NIGHTLIGHT_STEPS)[number]);
  if (idx === -1) {
    const k = Number.parseInt(cur, 10);
    idx = Number.isFinite(k) ? (k > 4300 ? 1 : k > 3300 ? 2 : 3) : 0;
  }
  const nextIdx = Math.max(0, Math.min(NIGHTLIGHT_STEPS.length - 1, idx + delta));
  if (nextIdx === idx) return;
  const next = NIGHTLIGHT_STEPS[nextIdx]!;
  registry.set(nightlightStatusAtom, next);
  enqueueNightlight(next === "off" ? ["off"] : ["set", next.slice(0, -1)]);
}

export async function readBrightnessPercent(): Promise<number | null> {
  try {
    const pct = Number.parseInt(((await execCommand(["brightnessctl", "-m"])).trim().split(",")[3] ?? "").replace("%", ""), 10);
    return Number.isFinite(pct) ? Math.max(0, Math.min(100, pct)) : 0;
  } catch {
    return null;
  }
}
