import GLib from "gi://GLib"
import Gio from "gi://Gio"
import { createState } from "gnim"

export interface HyprWorkspace {
  address: string
  id?: number
  name: string
  monitor: string
  monitorID: number
  windows: number
}

export interface HyprMonitor {
  id: number
  name: string
  focused: boolean
  activeWorkspace?: {
    address?: string
    id?: number
    name: string
  }
}

const RUNTIME_DIR = GLib.getenv("XDG_RUNTIME_DIR") || `/run/user/${GLib.get_user_name()}`
const HIS = GLib.getenv("HYPRLAND_INSTANCE_SIGNATURE") || ""
const SOCKET1 = HIS ? `${RUNTIME_DIR}/hypr/${HIS}/.socket.sock` : ""
const SOCKET2 = HIS ? `${RUNTIME_DIR}/hypr/${HIS}/.socket2.sock` : ""

const encoder = new TextEncoder()
const decoder = new TextDecoder()

function socketRequest(command: string): string {
  if (!SOCKET1) return ""
  try {
    const client = new Gio.SocketClient()
    const conn = client.connect(Gio.UnixSocketAddress.new(SOCKET1), null)
    const out = conn.get_output_stream()
    out.write_all(encoder.encode(command), null)
    out.flush(null)

    const input = conn.get_input_stream()
    const chunks: Uint8Array[] = []
    while (true) {
      const bytes = input.read_bytes(16384, null)
      const data = bytes.toArray()
      if (data.length === 0) break
      chunks.push(data)
    }
    conn.close(null)

    const total = chunks.reduce((sum, c) => sum + c.length, 0)
    const merged = new Uint8Array(total)
    let offset = 0
    for (const c of chunks) {
      merged.set(c, offset)
      offset += c.length
    }
    return decoder.decode(merged)
  } catch (err) {
    console.error(`hyprland ipc request "${command}" failed:`, err)
    return ""
  }
}

function sortWorkspaces(list: HyprWorkspace[]): HyprWorkspace[] {
  return list
    .filter((w) => w.name && !w.name.startsWith("special:"))
    .sort((a, b) => {
      const aNum = /^[0-9]+$/.test(a.name)
      const bNum = /^[0-9]+$/.test(b.name)
      if (aNum && bNum) return Number(a.name) - Number(b.name)
      if (aNum !== bNum) return aNum ? -1 : 1
      return a.name.localeCompare(b.name)
    })
}

const [workspaces, setWorkspaces] = createState<HyprWorkspace[]>([])
const [activeByMonitor, setActiveByMonitor] = createState<Record<string, string>>({})

let refreshPending = false

function refreshState() {
  if (!SOCKET1) return
  try {
    const wsRaw = socketRequest("j/workspaces")
    const monRaw = socketRequest("j/monitors")
    if (wsRaw) {
      const parsed = JSON.parse(wsRaw) as HyprWorkspace[]
      setWorkspaces(sortWorkspaces(parsed))
    }
    if (monRaw) {
      const mons = JSON.parse(monRaw) as HyprMonitor[]
      const active: Record<string, string> = {}
      for (const mon of mons) {
        if (mon.name && mon.activeWorkspace?.name) {
          active[mon.name] = mon.activeWorkspace.name
        }
      }
      setActiveByMonitor(active)
    }
  } catch (err) {
    console.error("hyprland refreshState failed:", err)
  }
}

function scheduleRefresh() {
  if (refreshPending) return
  refreshPending = true
  GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
    refreshPending = false
    refreshState()
    return GLib.SOURCE_REMOVE
  })
}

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
])

let listenerStarted = false

function startEventListener() {
  if (listenerStarted || !SOCKET2) return
  listenerStarted = true
  refreshState()

  try {
    const client = new Gio.SocketClient()
    const conn = client.connect(Gio.UnixSocketAddress.new(SOCKET2), null)
    const stream = new Gio.DataInputStream({
      base_stream: conn.get_input_stream(),
      close_base_stream: true,
    })

    const readNext = () => {
      stream.read_line_async(GLib.PRIORITY_DEFAULT, null, (_src, res) => {
        try {
          const [lineBytes] = stream.read_line_finish(res)
          if (lineBytes === null) return
          const line = decoder.decode(lineBytes)
          const sep = line.indexOf(">>")
          const eventName = sep >= 0 ? line.slice(0, sep) : line
          if (RELEVANT_EVENTS.has(eventName)) {
            scheduleRefresh()
          }
          readNext()
        } catch (err) {
          console.error("hyprland event socket read failed:", err)
        }
      })
    }

    readNext()
  } catch (err) {
    console.error("hyprland event socket connect failed:", err)
  }
}

/**
 * Switch workspace using Hyprland 0.57 Lua-safe dispatcher syntax (matches hyprland.lua).
 * Named workspaces (T, M, O, B) have no numeric `id` in Hyprland 0.57 JSON.
 */
export function focusWorkspace(ws: HyprWorkspace) {
  if (/^-?[0-9]+$/.test(ws.name)) {
    const id = ws.id ?? Number(ws.name)
    socketRequest(`dispatch hl.dsp.focus{ workspace = ${id} }`)
  } else {
    const safe = ws.name.replace(/'/g, "")
    socketRequest(`dispatch hl.dsp.focus{ workspace = 'name:${safe}' }`)
  }
}

export function getHyprland() {
  startEventListener()
  return {
    workspaces,
    activeByMonitor,
    focusWorkspace,
  }
}
