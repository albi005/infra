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

const HyprKeyboardSchema = Schema.Struct({
  name: Schema.optional(Schema.String),
  layout: Schema.optional(Schema.String),
  active_layout_index: Schema.optional(Schema.Number),
  active_keymap: Schema.optional(Schema.String),
  main: Schema.optional(Schema.Boolean),
});

const HyprDevicesSchema = Schema.Struct({
  keyboards: Schema.optional(Schema.Array(HyprKeyboardSchema)),
});

export interface KeyboardLayoutState {
  readonly code: string;
  readonly keymap: string;
  readonly isUs: boolean;
  readonly usIndex: number;
}

const DEFAULT_KEYBOARD_LAYOUT: KeyboardLayoutState = {
  code: "us",
  keymap: "English (US)",
  isUs: true,
  usIndex: 0,
};

const decodeWorkspaces = Schema.decodeUnknownEffect(Schema.Array(HyprWorkspaceSchema));
const decodeMonitors = Schema.decodeUnknownEffect(Schema.Array(HyprMonitorSchema));
const decodeDevices = Schema.decodeUnknownEffect(HyprDevicesSchema);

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
  "activelayout",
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
export const keyboardLayoutAtom = Atom.make<KeyboardLayoutState>(DEFAULT_KEYBOARD_LAYOUT).pipe(Atom.keepAlive);

function isUsCode(code: string): boolean {
  return code === "us" || code.startsWith("us(");
}

function extractKeyboardLayout(
  keyboards: readonly (typeof HyprKeyboardSchema.Type)[] | undefined,
): KeyboardLayoutState {
  if (!keyboards || keyboards.length === 0) return DEFAULT_KEYBOARD_LAYOUT;
  const kbd = keyboards.find((k) => k.main) ?? keyboards[0]!;
  const layouts = (kbd.layout ?? "")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  const idx = kbd.active_layout_index ?? 0;
  const rawCode = layouts[idx] ?? "";
  const keymap = (kbd.active_keymap ?? "").trim();
  const foundUs = layouts.findIndex(isUsCode);
  const usIndex = foundUs >= 0 ? foundUs : 0;
  const isUs = rawCode
    ? isUsCode(rawCode)
    : keymap
      ? /english\s*\(us\)/i.test(keymap) || keymap.toLowerCase() === "us"
      : true;
  const code = rawCode || keymap.slice(0, 2).toLowerCase() || "??";
  return { code, keymap, isUs, usIndex };
}

export const monitorWorkspacesAtom = Atom.family((monitorName: string) =>
  Atom.readable((get) => get(workspacesAtom).filter((w) => w.monitor === monitorName)),
);

const parseJson = (command: string, raw: string) =>
  Effect.try({
    try: () => JSON.parse(raw) as unknown,
    catch: (e) => new HyprlandIpcError({ command, message: String(e) }),
  });

const refreshState = Effect.fn("Hyprland.refreshState")(function* (
  includeWorkspaces: boolean,
  includeDevices: boolean,
) {
  if (!socket1) return;
  const [wsRaw, monRaw, devRaw] = yield* Effect.all([
    includeWorkspaces ? socketRequest("j/workspaces") : Effect.succeed(""),
    includeWorkspaces ? socketRequest("j/monitors") : Effect.succeed(""),
    includeDevices ? socketRequest("j/devices") : Effect.succeed(""),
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
  if (devRaw) {
    const decoded = yield* decodeDevices(yield* parseJson("j/devices", devRaw));
    const next = extractKeyboardLayout(decoded.keyboards);
    const prev = registry.get(keyboardLayoutAtom);
    if (
      prev.code !== next.code ||
      prev.keymap !== next.keymap ||
      prev.isUs !== next.isUs ||
      prev.usIndex !== next.usIndex
    ) {
      registry.set(keyboardLayoutAtom, next);
    }
  }
});

// Serialize & coalesce refreshes so older replies never overwrite newer state
let refreshInFlight = false;
let workspacesQueued = false;
let devicesQueued = false;

function scheduleRefresh(workspaces: boolean, devices: boolean): void {
  if (workspaces) workspacesQueued = true;
  if (devices) devicesQueued = true;
  if (refreshInFlight) return;
  refreshInFlight = true;
  void (async () => {
    try {
      while (workspacesQueued || devicesQueued) {
        const fetchWorkspaces = workspacesQueued;
        const fetchDevices = devicesQueued;
        workspacesQueued = false;
        devicesQueued = false;
        await Effect.runPromise(
          refreshState(fetchWorkspaces, fetchDevices).pipe(
            Effect.catch((err) => Effect.logError("hyprland refresh failed", err)),
          ),
        );
      }
    } finally {
      refreshInFlight = false;
    }
  })();
}

const listenOnce = Effect.fn("Hyprland.listenOnce")(function* () {
  if (!socket2) return;
  scheduleRefresh(true, true);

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
            const event = sep >= 0 ? line.slice(0, sep) : line;
            if (event === "activelayout") scheduleRefresh(false, true);
            else if (RELEVANT_EVENTS.has(event)) scheduleRefresh(true, false);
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

export function switchToUsLayout(): void {
  const { usIndex } = registry.get(keyboardLayoutAtom);
  Effect.runFork(
    socketRequest(`switchxkblayout all ${usIndex}`).pipe(
      Effect.catch((err) => Effect.logError("hyprland switchToUsLayout failed", err)),
    ),
  );
}
