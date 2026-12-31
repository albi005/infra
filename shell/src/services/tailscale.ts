import { existsSync, watch, type FSWatcher } from "node:fs";
import { basename, dirname } from "node:path";
import { Effect, Fiber, Schema } from "effect";
import { Atom } from "effect/reactivity";
import { registry } from "../ui/runtime.ts";
import { execCommand, spawnDetached } from "./system.ts";

export const EXPECTED_TAILNET = "alb1.hu";
const TAILSCALED_SOCK = "/run/tailscale/tailscaled.sock";
const TAILSCALED_DIR = dirname(TAILSCALED_SOCK);
const TAILSCALED_SOCK_NAME = basename(TAILSCALED_SOCK);
const TAILSCALED_DIR_NAME = basename(TAILSCALED_DIR);

// Tailscale ipn.NotifyWatchOpt:
// NotifyInitialState (1 << 1) | NotifyNoPrivateKeys (1 << 4).
// Omits NotifyWatchEngineUpdates (1 << 0) to avoid periodic engine-stats wakeups.
const WATCH_IPN_MASK = 2 | 16;

// Bounded retry delays for bind()->listen() startup race when tailscaled.sock already exists.
const STARTUP_BACKOFF_MS = [100, 250, 500, 1000, 2000] as const;

const TailscaleStatusSchema = Schema.Struct({
  BackendState: Schema.optional(Schema.String),
  CurrentTailnet: Schema.optional(
    Schema.NullOr(
      Schema.Struct({
        Name: Schema.optional(Schema.String),
      }),
    ),
  ),
  Self: Schema.optional(
    Schema.NullOr(
      Schema.Struct({
        Online: Schema.optional(Schema.Boolean),
      }),
    ),
  ),
});

const IpnNotifySchema = Schema.Struct({
  State: Schema.optional(Schema.NullOr(Schema.Unknown)),
  Prefs: Schema.optional(Schema.NullOr(Schema.Unknown)),
  NetMap: Schema.optional(Schema.NullOr(Schema.Unknown)),
  Health: Schema.optional(Schema.NullOr(Schema.Unknown)),
  LoginFinished: Schema.optional(Schema.NullOr(Schema.Unknown)),
  ErrMessage: Schema.optional(Schema.NullOr(Schema.Unknown)),
});

const decodeTailscaleStatus = Schema.decodeUnknownEffect(TailscaleStatusSchema);
const decodeIpnNotify = Schema.decodeUnknownSync(IpnNotifySchema);

class TailscaleApiError extends Schema.TaggedError<TailscaleApiError>()("TailscaleApiError", {
  message: Schema.String,
}) {}

export type TailscaleProblem =
  | "none"
  | "wrong-tailnet"
  | "offline"
  | "stopped"
  | "needs-login"
  | "unavailable";

export interface TailscaleState {
  readonly loaded: boolean;
  readonly backendState: string;
  readonly tailnet: string | null;
  readonly online: boolean;
  readonly problem: TailscaleProblem;
}

const INITIAL_STATE: TailscaleState = {
  loaded: false,
  backendState: "",
  tailnet: null,
  online: false,
  problem: "none",
};

const UNAVAILABLE_STATE: TailscaleState = {
  loaded: true,
  backendState: "Unavailable",
  tailnet: null,
  online: false,
  problem: "unavailable",
};

export const tailscaleStateAtom = Atom.make<TailscaleState>(INITIAL_STATE).pipe(Atom.keepAlive);
export const tailscaleNoticeVisibleAtom = Atom.readable((get) => {
  const s = get(tailscaleStateAtom);
  return s.loaded && s.problem !== "none";
});

function setStateIfChanged(next: TailscaleState): void {
  const prev = registry.get(tailscaleStateAtom);
  if (
    prev.loaded === next.loaded &&
    prev.backendState === next.backendState &&
    prev.tailnet === next.tailnet &&
    prev.online === next.online &&
    prev.problem === next.problem
  ) {
    return;
  }
  registry.set(tailscaleStateAtom, next);
}

const fetchStatus = Effect.fn("Tailscale.fetchStatus")(function* (): Effect.fn.Return<
  TailscaleState,
  TailscaleApiError
> {
  const json = yield* Effect.tryPromise({
    try: async () => {
      const res = await fetch("http://local-tailscaled.sock/localapi/v0/status?peers=false", {
        unix: TAILSCALED_SOCK,
        signal: AbortSignal.timeout(5000),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return (await res.json()) as unknown;
    },
    catch: (e) => new TailscaleApiError({ message: String(e) }),
  });

  const decoded = yield* decodeTailscaleStatus(json).pipe(
    Effect.mapError((e) => new TailscaleApiError({ message: String(e) })),
  );

  const backendState = decoded.BackendState ?? "Unknown";
  const tailnet = decoded.CurrentTailnet?.Name?.trim() || null;
  const online = decoded.Self?.Online ?? false;

  let problem: TailscaleProblem;
  if (backendState === "NeedsLogin" || backendState === "NeedsMachineAuth") {
    problem = "needs-login";
  } else if (backendState !== "Running") {
    problem = "stopped";
  } else if (tailnet !== EXPECTED_TAILNET) {
    problem = "wrong-tailnet";
  } else if (!online) {
    problem = "offline";
  } else {
    problem = "none";
  }

  return {
    loaded: true,
    backendState,
    tailnet,
    online,
    problem,
  };
});

const refreshOnce = Effect.fn("Tailscale.refreshOnce")(function* () {
  const next = yield* fetchStatus().pipe(Effect.catch(() => Effect.succeed(UNAVAILABLE_STATE)));
  setStateIfChanged(next);
});

// Serialize & coalesce refreshes so rapid IPN bursts never apply out of order
let refreshInFlight = false;
let refreshQueued = false;

export function refreshTailscaleStatus(): void {
  refreshQueued = true;
  if (refreshInFlight) return;
  refreshInFlight = true;
  void (async () => {
    try {
      while (refreshQueued) {
        refreshQueued = false;
        await Effect.runPromise(refreshOnce());
      }
    } finally {
      refreshInFlight = false;
    }
  })();
}

function isRelevantNotify(line: string): boolean {
  try {
    const n = decodeIpnNotify(JSON.parse(line) as unknown);
    return (
      n.State != null ||
      n.Prefs != null ||
      n.NetMap != null ||
      n.Health != null ||
      n.LoginFinished != null ||
      n.ErrMessage != null
    );
  } catch {
    return true;
  }
}

/** Park with zero wakeups until `tailscaled.sock` (or `/run/tailscale`) is created/replaced. */
const waitForSocketChange = Effect.fn("Tailscale.waitForSocketChange")(function* (
  allowImmediateIfPresent: boolean,
) {
  yield* Effect.callback<void>((resume) => {
    let settled = false;
    let watcher: FSWatcher | null = null;

    const cleanup = () => {
      try {
        watcher?.close();
      } catch {}
      watcher = null;
    };

    const done = () => {
      if (settled) return;
      settled = true;
      cleanup();
      resume(Effect.void);
    };

    let watchingSockDir = true;
    try {
      watcher = watch(TAILSCALED_DIR, (_event, filename) => {
        if (!filename || String(filename) === TAILSCALED_SOCK_NAME) done();
      });
    } catch {
      watchingSockDir = false;
      watcher = watch(dirname(TAILSCALED_DIR), (_event, filename) => {
        if (!filename || String(filename) === TAILSCALED_DIR_NAME) done();
      });
    }
    watcher.on("error", done);

    // Close the race window if the dir or socket appeared right before watch() attached
    if (!watchingSockDir && existsSync(TAILSCALED_DIR)) done();
    else if (watchingSockDir && allowImmediateIfPresent && existsSync(TAILSCALED_SOCK)) done();

    return Effect.sync(() => {
      settled = true;
      cleanup();
    });
  });
});

/** Stream IPN bus events; resolves with `true` if connected before closing, `false` if connect failed. */
const watchOnce = Effect.fn("Tailscale.watchOnce")(function* () {
  return yield* Effect.callback<boolean>((resume) => {
    const ac = new AbortController();
    let cancelled = false;
    let settled = false;
    let connected = false;

    const finish = () => {
      if (settled) return;
      settled = true;
      if (!cancelled) setStateIfChanged(UNAVAILABLE_STATE);
      resume(Effect.succeed(connected));
    };

    void (async () => {
      try {
        const res = await fetch(
          `http://local-tailscaled.sock/localapi/v0/watch-ipn-bus?mask=${WATCH_IPN_MASK}`,
          {
            unix: TAILSCALED_SOCK,
            signal: ac.signal,
          },
        );
        if (!res.ok || !res.body) {
          finish();
          return;
        }

        connected = true;
        refreshTailscaleStatus();

        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";

        while (!cancelled) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          for (let nl = buffer.indexOf("\n"); nl !== -1; nl = buffer.indexOf("\n")) {
            const line = buffer.slice(0, nl).trim();
            buffer = buffer.slice(nl + 1);
            if (line && isRelevantNotify(line)) refreshTailscaleStatus();
          }
        }

        if (!cancelled) finish();
      } catch {
        if (!cancelled) finish();
      }
    })();

    return Effect.sync(() => {
      cancelled = true;
      ac.abort();
    });
  });
});

const watchLoop = Effect.fn("Tailscale.watchLoop")(function* () {
  let connectFailures = 0;
  while (true) {
    if (!existsSync(TAILSCALED_SOCK)) {
      setStateIfChanged(UNAVAILABLE_STATE);
      connectFailures = 0;
      yield* waitForSocketChange(true);
      continue;
    }

    const hadConnected = yield* watchOnce();
    if (hadConnected) connectFailures = 0;

    if (!existsSync(TAILSCALED_SOCK)) {
      connectFailures = 0;
      yield* waitForSocketChange(true);
      continue;
    }

    const backoffMs = STARTUP_BACKOFF_MS[connectFailures];
    if (backoffMs !== undefined) {
      connectFailures++;
      // Handle bind()->listen() race without blocking if the socket is replaced sooner.
      yield* Effect.raceFirst(Effect.sleep(`${backoffMs} millis`), waitForSocketChange(false));
    } else {
      // Stale socket file; park with zero wakeups until recreated.
      connectFailures = 0;
      yield* waitForSocketChange(false);
    }
  }
});

let watchFiber: Fiber.Fiber<void, never> | null = null;

export function startTailscaleWatcher(): void {
  if (watchFiber) return;
  watchFiber = Effect.runFork(watchLoop());
}

export function stopTailscaleWatcher(): void {
  if (!watchFiber) return;
  const fiber = watchFiber;
  watchFiber = null;
  Effect.runFork(Fiber.interrupt(fiber));
}

let actionInFlight = false;

export function connectExpectedTailnet(): void {
  if (actionInFlight) return;
  const state = registry.get(tailscaleStateAtom);

  if (state.problem === "needs-login") {
    const terminal = process.env.TERMINAL || "alacritty";
    const script = `tailscale up; printf '\\nPress Enter to close...'; read -r _`;
    if (terminal === "wezterm") spawnDetached(["wezterm", "start", "--", "sh", "-c", script]);
    else spawnDetached([terminal, "-e", "sh", "-c", script]);
    return;
  }

  if (state.problem !== "wrong-tailnet" && state.problem !== "stopped") {
    refreshTailscaleStatus();
    return;
  }

  actionInFlight = true;
  void (async () => {
    try {
      if (state.tailnet !== EXPECTED_TAILNET) {
        try {
          await execCommand(["tailscale", "switch", EXPECTED_TAILNET]);
        } catch (err) {
          console.error(`tailscale switch ${EXPECTED_TAILNET} failed:`, err);
        }
      }
      if (state.problem === "stopped") {
        try {
          await execCommand(["tailscale", "up"]);
        } catch (err) {
          console.error("tailscale up failed:", err);
        }
      }
    } finally {
      actionInFlight = false;
      refreshTailscaleStatus();
    }
  })();
}
