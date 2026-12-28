import { Effect, Fiber, Schedule, Schema } from "effect";
import { Atom } from "effect/reactivity";
import { registry } from "../ui/runtime.ts";
import { RUNTIME_DIR } from "./system.ts";

export const HyprWorkspaceSchema = Schema.Struct({
  id: Schema.optional(Schema.Number),
  name: Schema.String,
  monitor: Schema.String,
});
export type HyprWorkspace = typeof HyprWorkspaceSchema.Type;

const HyprMonitorSchema = Schema.Struct({
  name: Schema.String,
  focused: Schema.optional(Schema.Boolean),
  activeWorkspace: Schema.optional(Schema.Struct({ name: Schema.String })),
});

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
  "workspace", "workspacev2",
  "createworkspace", "createworkspacev2",
  "destroyworkspace", "destroyworkspacev2",
  "moveworkspace", "moveworkspacev2",
  "renameworkspace",
  "focusedmon", "focusedmonv2",
  "monitoradded", "monitoraddedv2",
  "monitorremoved", "monitorremovedv2",
]);

function sortWorkspaces(list: readonly HyprWorkspace[]): HyprWorkspace[] {
  return list
    .filter((w) => w.name && !w.name.startsWith("special:"))
    .sort((a, b) => {
      const aNum = /^[0-9]+$/.test(a.name);
      const bNum = /^[0-9]+$/.test(b.name);
      if (aNum && bNum) return Number(a.name) - Number(b.name);
      return aNum !== bNum ? (aNum ? -1 : 1) : a.name.localeCompare(b.name);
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
    const fail = (err: unknown) =>
      finish(Effect.fail(new HyprlandIpcError({ command, message: String(err) })));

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
          finish(Effect.succeed(Buffer.concat(chunks).toString("utf8")));
        },
        error: (_sock, err) => fail(err),
        connectError: (_sock, err) => fail(err),
      },
    }).catch(fail);
  });
});

export const workspacesAtom = Atom.make<readonly HyprWorkspace[]>([]).pipe(Atom.keepAlive);
export const activeByMonitorAtom = Atom.make<Readonly<Record<string, string>>>({}).pipe(Atom.keepAlive);
export const focusedMonitorAtom = Atom.make<string>("").pipe(Atom.keepAlive);

export const monitorWorkspacesAtom = Atom.family((monitorName: string) =>
  Atom.readable((get) => get(workspacesAtom).filter((w) => w.monitor === monitorName)),
);

const parseJson = (command: string, raw: string) =>
  Effect.try({
    try: () => JSON.parse(raw) as unknown,
    catch: (e) => new HyprlandIpcError({ command, message: String(e) }),
  });

const refreshState = Effect.fn("Hyprland.refreshState")(function* () {
  if (!socket1) return;
  const [wsRaw, monRaw] = yield* Effect.all([
    socketRequest("j/workspaces"),
    socketRequest("j/monitors"),
  ]);
  if (wsRaw) {
    registry.set(workspacesAtom, sortWorkspaces(yield* decodeWorkspaces(yield* parseJson("j/workspaces", wsRaw))));
  }
  if (monRaw) {
    const decoded = yield* decodeMonitors(yield* parseJson("j/monitors", monRaw));
    const active: Record<string, string> = {};
    let focusedMon = "";
    for (const mon of decoded) {
      if (mon.name && mon.activeWorkspace?.name) active[mon.name] = mon.activeWorkspace.name;
      if (mon.focused && mon.name) focusedMon = mon.name;
    }
    registry.set(activeByMonitorAtom, active);
    registry.set(focusedMonitorAtom, focusedMon);
  }
});

// Serialize & coalesce refreshes so older replies never overwrite newer state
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
    const fail = (err: unknown) => {
      if (settled) return;
      settled = true;
      resume(Effect.fail(new HyprlandIpcError({ command: "socket2", message: String(err) })));
    };

    void Bun.connect({
      unix: socket2,
      socket: {
        open(sock) {
          if (cancelled) sock.end();
          else sockRef = sock;
        },
        data(_sock, chunk) {
          buffer += decoder.decode(chunk, { stream: true });
          for (let nl = buffer.indexOf("\n"); nl !== -1; nl = buffer.indexOf("\n")) {
            const line = buffer.slice(0, nl);
            buffer = buffer.slice(nl + 1);
            const sep = line.indexOf(">>");
            if (RELEVANT_EVENTS.has(sep >= 0 ? line.slice(0, sep) : line)) scheduleRefresh();
          }
        },
        close: () => fail("closed"),
        error: (_sock, err) => fail(err),
        connectError: (_sock, err) => fail(err),
      },
    }).catch(fail);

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
    listenOnce().pipe(Effect.retry(Schedule.spaced("1 second")), Effect.catch(() => Effect.void)),
  );
}

export function stopHyprlandListener(): void {
  if (!listenerFiber) return;
  const fiber = listenerFiber;
  listenerFiber = null;
  Effect.runFork(Fiber.interrupt(fiber));
}

export function focusWorkspace(ws: HyprWorkspace): void {
  const cmd = /^-?[0-9]+$/.test(ws.name)
    ? `dispatch hl.dsp.focus{ workspace = ${ws.id ?? Number(ws.name)} }`
    : `dispatch hl.dsp.focus{ workspace = 'name:${ws.name.replace(/'/g, "")}' }`;
  Effect.runFork(
    socketRequest(cmd).pipe(Effect.catch((err) => Effect.logError("hyprland focusWorkspace failed", err))),
  );
}
