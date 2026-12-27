import { Effect, Fiber, Schedule, Schema } from "effect";
import { Atom } from "effect/reactivity";
import { registry } from "../ui/runtime.ts";
import { RUNTIME_DIR } from "./system.ts";

export const HyprWorkspaceSchema = Schema.Struct({
  address: Schema.optional(Schema.String),
  id: Schema.optional(Schema.Number),
  name: Schema.String,
  monitor: Schema.String,
  monitorID: Schema.optional(Schema.Number),
  windows: Schema.optional(Schema.Number),
});

export type HyprWorkspace = typeof HyprWorkspaceSchema.Type;

export const HyprMonitorSchema = Schema.Struct({
  id: Schema.Number,
  name: Schema.String,
  focused: Schema.optional(Schema.Boolean),
  activeWorkspace: Schema.optional(
    Schema.Struct({
      address: Schema.optional(Schema.String),
      id: Schema.optional(Schema.Number),
      name: Schema.String,
    }),
  ),
});

export type HyprMonitor = typeof HyprMonitorSchema.Type;

const decodeWorkspaces = Schema.decodeUnknownEffect(Schema.Array(HyprWorkspaceSchema));
const decodeMonitors = Schema.decodeUnknownEffect(Schema.Array(HyprMonitorSchema));

class HyprlandIpcError extends Schema.TaggedError<HyprlandIpcError>()("HyprlandIpcError", {
  command: Schema.String,
  message: Schema.String,
}) {}

const his = process.env.HYPRLAND_INSTANCE_SIGNATURE || "";
const socket1 = his ? `${RUNTIME_DIR}/hypr/${his}/.socket.sock` : "";
const socket2 = his ? `${RUNTIME_DIR}/hypr/${his}/.socket2.sock` : "";

const RELEVANT_EVENTS = new Set([
  "workspace",
  "workspacev2",
  "createworkspace",
  "createworkspacev2",
  "destroyworkspace",
  "destroyworkspacev2",
  "moveworkspace",
  "moveworkspacev2",
  "renameworkspace",
  "focusedmon",
  "focusedmonv2",
  "monitoradded",
  "monitoraddedv2",
  "monitorremoved",
  "monitorremovedv2",
]);

function sortWorkspaces(list: readonly HyprWorkspace[]): HyprWorkspace[] {
  return list
    .filter((w) => w.name && !w.name.startsWith("special:"))
    .sort((a, b) => {
      const aNum = /^[0-9]+$/.test(a.name);
      const bNum = /^[0-9]+$/.test(b.name);
      if (aNum && bNum) return Number(a.name) - Number(b.name);
      if (aNum !== bNum) return aNum ? -1 : 1;
      return a.name.localeCompare(b.name);
    });
}

export const socketRequest = Effect.fn("Hyprland.socketRequest")(function* (
  command: string,
): Effect.fn.Return<string, HyprlandIpcError> {
  if (!socket1) return "";
  return yield* Effect.callback<string, HyprlandIpcError>((resume) => {
    const chunks: Uint8Array[] = [];
    let settled = false;
    const finish = (eff: Effect.Effect<string, HyprlandIpcError>) => {
      if (settled) return;
      settled = true;
      resume(eff);
    };

    void Bun.connect({
      unix: socket1,
      socket: {
        open(sock) {
          sock.write(command);
          sock.flush();
        },
        data(_sock, data) {
          chunks.push(new Uint8Array(data));
        },
        close() {
          const total = chunks.reduce((sum, c) => sum + c.length, 0);
          const merged = new Uint8Array(total);
          let offset = 0;
          for (const c of chunks) {
            merged.set(c, offset);
            offset += c.length;
          }
          finish(Effect.succeed(new TextDecoder().decode(merged)));
        },
        error(_sock, err) {
          finish(Effect.fail(new HyprlandIpcError({ command, message: String(err) })));
        },
        connectError(_sock, err) {
          finish(Effect.fail(new HyprlandIpcError({ command, message: String(err) })));
        },
      },
    }).catch((err) => {
      finish(Effect.fail(new HyprlandIpcError({ command, message: String(err) })));
    });
  });
});

export const workspacesAtom = Atom.make<readonly HyprWorkspace[]>([]).pipe(Atom.keepAlive);
export const activeByMonitorAtom = Atom.make<Readonly<Record<string, string>>>({}).pipe(
  Atom.keepAlive,
);
export const focusedMonitorAtom = Atom.make<string>("").pipe(Atom.keepAlive);

export const monitorWorkspacesAtom = Atom.family((monitorName: string) =>
  Atom.readable((get) => get(workspacesAtom).filter((w) => w.monitor === monitorName)),
);

const refreshState = Effect.fn("Hyprland.refreshState")(function* () {
  if (!socket1) return;
  const [wsRaw, monRaw] = yield* Effect.all([
    socketRequest("j/workspaces"),
    socketRequest("j/monitors"),
  ]);

  if (wsRaw) {
    const parsed = yield* Effect.try({
      try: () => JSON.parse(wsRaw) as unknown,
      catch: (e) => new HyprlandIpcError({ command: "j/workspaces", message: String(e) }),
    });
    const decoded = yield* decodeWorkspaces(parsed);
    registry.set(workspacesAtom, sortWorkspaces(decoded));
  }

  if (monRaw) {
    const parsed = yield* Effect.try({
      try: () => JSON.parse(monRaw) as unknown,
      catch: (e) => new HyprlandIpcError({ command: "j/monitors", message: String(e) }),
    });
    const decoded = yield* decodeMonitors(parsed);
    const active: Record<string, string> = {};
    let focusedMon = "";
    for (const mon of decoded) {
      if (mon.name && mon.activeWorkspace?.name) {
        active[mon.name] = mon.activeWorkspace.name;
      }
      if (mon.focused && mon.name) {
        focusedMon = mon.name;
      }
    }
    registry.set(activeByMonitorAtom, active);
    registry.set(focusedMonitorAtom, focusedMon);
  }
});

// Serialize & coalesce refreshes so older replies can never overwrite newer state
let refreshInFlight = false;
let refreshQueued = false;

function scheduleRefresh(): void {
  refreshQueued = true;
  if (refreshInFlight) return;
  refreshInFlight = true;

  void (async () => {
    try {
      while (refreshQueued) {
        refreshQueued = false;
        await Effect.runPromise(
          refreshState().pipe(Effect.catch((err) => Effect.logError("hyprland refresh failed", err))),
        );
      }
    } finally {
      refreshInFlight = false;
    }
  })();
}

const listenOnce = Effect.fn("Hyprland.listenOnce")(function* () {
  if (!socket2) return;
  scheduleRefresh();

  yield* Effect.callback<void, HyprlandIpcError>((resume) => {
    const decoder = new TextDecoder();
    let buffer = "";
    let sockRef: { end(): void } | null = null;
    let cancelled = false;
    let settled = false;
    const done = (eff: Effect.Effect<void, HyprlandIpcError>) => {
      if (settled) return;
      settled = true;
      resume(eff);
    };

    void Bun.connect({
      unix: socket2,
      socket: {
        open(sock) {
          if (cancelled) {
            sock.end();
            return;
          }
          sockRef = sock;
        },
        data(_sock, chunk) {
          buffer += decoder.decode(chunk, { stream: true });
          let nl = buffer.indexOf("\n");
          while (nl !== -1) {
            const line = buffer.slice(0, nl);
            buffer = buffer.slice(nl + 1);
            const sep = line.indexOf(">>");
            const eventName = sep >= 0 ? line.slice(0, sep) : line;
            if (RELEVANT_EVENTS.has(eventName)) {
              scheduleRefresh();
            }
            nl = buffer.indexOf("\n");
          }
        },
        close() {
          done(Effect.fail(new HyprlandIpcError({ command: "socket2", message: "closed" })));
        },
        error(_sock, err) {
          done(Effect.fail(new HyprlandIpcError({ command: "socket2", message: String(err) })));
        },
        connectError(_sock, err) {
          done(Effect.fail(new HyprlandIpcError({ command: "socket2", message: String(err) })));
        },
      },
    }).catch((err) => {
      done(Effect.fail(new HyprlandIpcError({ command: "socket2", message: String(err) })));
    });

    return Effect.sync(() => {
      cancelled = true;
      sockRef?.end();
      sockRef = null;
    });
  });
});

let listenerFiber: Fiber.Fiber<void, never> | null = null;

export function startHyprlandListener(): void {
  if (listenerFiber || !socket2) return;
  listenerFiber = Effect.runFork(
    listenOnce().pipe(
      Effect.retry(Schedule.spaced("1 second")),
      Effect.catch(() => Effect.void),
    ),
  );
}

export function stopHyprlandListener(): void {
  if (!listenerFiber) return;
  const fiber = listenerFiber;
  listenerFiber = null;
  Effect.runFork(Fiber.interrupt(fiber));
}

/**
 * Switch workspace using Hyprland 0.57 Lua-safe dispatcher syntax (matches hyprland.lua).
 * Named workspaces (T, M, O, B) have no numeric `id` in Hyprland 0.57 JSON.
 */
export function focusWorkspace(ws: HyprWorkspace): void {
  const cmd = /^-?[0-9]+$/.test(ws.name)
    ? `dispatch hl.dsp.focus{ workspace = ${ws.id ?? Number(ws.name)} }`
    : `dispatch hl.dsp.focus{ workspace = 'name:${ws.name.replace(/'/g, "")}' }`;
  Effect.runFork(
    socketRequest(cmd).pipe(
      Effect.catch((err) => Effect.logError("hyprland focusWorkspace failed", err)),
    ),
  );
}
