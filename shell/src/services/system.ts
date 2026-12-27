import * as GLib from "@gtkx/gi/glib";
import { Effect, Schema } from "effect";
import { Atom } from "effect/reactivity";
import { registry } from "../ui/runtime.ts";

export class CommandError extends Schema.TaggedError<CommandError>()("CommandError", {
  command: Schema.String,
  exitCode: Schema.Number,
  stderr: Schema.String,
}) {}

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

export const execCommand = Effect.fn("System.execCommand")(function* (
  argv: readonly string[],
): Effect.fn.Return<string, CommandError> {
  const proc = Bun.spawn([...argv], {
    env: cleanChildEnv(),
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, exitCode] = yield* Effect.promise(() =>
    Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]),
  );
  if (exitCode !== 0) {
    return yield* new CommandError({
      command: argv.join(" "),
      exitCode,
      stderr: stderr.trim(),
    });
  }
  return stdout.trimEnd();
});

export const spawnDetached = Effect.fn("System.spawnDetached")(function* (
  argv: readonly string[],
) {
  yield* Effect.sync(() => {
    const proc = Bun.spawn([...argv], {
      env: cleanChildEnv(),
      stdout: "ignore",
      stderr: "ignore",
      stdin: "ignore",
    });
    proc.unref();
  });
});

export function runEffect<A, E>(eff: Effect.Effect<A, E>): void {
  Effect.runFork(
    eff.pipe(Effect.catch((err) => Effect.logError("shell effect failed", err))),
  );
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

export const refreshNightlight = Effect.fn("System.refreshNightlight")(function* () {
  const out = yield* execCommand(["nightlight", "status"]).pipe(
    Effect.catch(() => Effect.succeed("off")),
  );
  registry.set(nightlightStatusAtom, out.trim() || "off");
});

export const toggleNightlight = Effect.fn("System.toggleNightlight")(function* () {
  yield* execCommand(["nightlight", "toggle"]).pipe(Effect.ignore);
  yield* refreshNightlight();
});

export const cycleNightlight = Effect.fn("System.cycleNightlight")(function* () {
  yield* execCommand(["nightlight", "cycle"]).pipe(Effect.ignore);
  yield* refreshNightlight();
});

export const readBrightnessPercent = Effect.fn("System.readBrightnessPercent")(function* () {
  const out = yield* execCommand(["brightnessctl", "-m"]);
  const parts = out.trim().split(",");
  const pctStr = (parts[3] ?? "").replace("%", "");
  const pct = Number.parseInt(pctStr, 10);
  return Number.isFinite(pct) ? Math.max(0, Math.min(100, pct)) : 0;
});
