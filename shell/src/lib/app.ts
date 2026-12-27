import "./overrides"
import GLib from "gi://GLib"
import GLibUnix from "gi://GLibUnix"
import Gio from "gi://Gio"
import Gdk from "gi://Gdk?version=4.0"
import Gtk from "gi://Gtk?version=4.0"
import { Accessor, createRoot, createState } from "gnim"

Gtk.init()
// Prevent LD_PRELOAD=libgtk4-layer-shell.so from leaking into spawned apps
GLib.unsetenv("LD_PRELOAD")

const RUNTIME_DIR = GLib.getenv("XDG_RUNTIME_DIR") || `/run/user/${GLib.get_user_name()}`
export const SOCKET_PATH = `${RUNTIME_DIR}/desktop-shell.sock`

const encoder = new TextEncoder()
const decoder = new TextDecoder()

function listMonitors(display: Gdk.Display): Gdk.Monitor[] {
  const model = display.get_monitors()
  const out: Gdk.Monitor[] = []
  const n = model.get_n_items()
  for (let i = 0; i < n; i++) {
    const mon = model.get_item(i)
    if (mon instanceof Gdk.Monitor) out.push(mon)
  }
  return out
}

export interface ShellConfig {
  cssPath?: string
  gtkTheme?: string
  requestHandler?: (cmd: string) => string | Promise<string>
  main: (monitors: Accessor<Gdk.Monitor[]>) => void
}

class DesktopShellApp {
  readonly gtkApp = new Gtk.Application({
    applicationId: "hu.alb1.DesktopShell",
    flags: Gio.ApplicationFlags.NON_UNIQUE,
  })

  #cssProvider: Gtk.CssProvider | null = null
  #socketService: Gio.SocketService | null = null

  get display(): Gdk.Display {
    const d = Gdk.Display.get_default()
    if (!d) throw new Error("Failed to open Wayland display")
    return d
  }

  applyCssFile(path: string): boolean {
    try {
      const [ok, bytes] = GLib.file_get_contents(path)
      if (!ok) return false
      const css = decoder.decode(bytes)
      const provider = new Gtk.CssProvider()
      provider.load_from_string(css)
      if (this.#cssProvider) {
        Gtk.StyleContext.remove_provider_for_display(this.display, this.#cssProvider)
      }
      Gtk.StyleContext.add_provider_for_display(
        this.display,
        provider,
        Gtk.STYLE_PROVIDER_PRIORITY_USER,
      )
      this.#cssProvider = provider
      return true
    } catch (err) {
      console.error(`Failed to load CSS from ${path}:`, err)
      return false
    }
  }

  #startSocket(handler?: (cmd: string) => string | Promise<string>) {
    try {
      GLib.unlink(SOCKET_PATH)
    } catch {
      // Ignore if socket does not exist
    }

    const service = new Gio.SocketService()
    service.add_address(
      Gio.UnixSocketAddress.new(SOCKET_PATH),
      Gio.SocketType.STREAM,
      Gio.SocketProtocol.DEFAULT,
      null,
    )

    service.connect("incoming", (_svc, conn: Gio.SocketConnection) => {
      const stream = new Gio.DataInputStream({
        base_stream: conn.get_input_stream(),
        close_base_stream: false,
      })
      stream.read_line_async(GLib.PRIORITY_DEFAULT, null, (_src, res) => {
        void (async () => {
          let reply = "ok"
          try {
            const [lineBytes] = stream.read_line_finish(res)
            const cmd = lineBytes ? decoder.decode(lineBytes).trim() : ""
            if (cmd.startsWith("reload-css ")) {
              const cssFile = cmd.slice("reload-css ".length).trim()
              reply = this.applyCssFile(cssFile) ? "reloaded css" : "css reload failed"
            } else if (cmd === "ping") {
              reply = "pong"
            } else if (cmd === "quit") {
              reply = "quitting"
              GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                this.gtkApp.quit()
                return GLib.SOURCE_REMOVE
              })
            } else if (handler) {
              reply = await handler(cmd)
            } else {
              reply = `unknown request: ${cmd}`
            }
          } catch (err) {
            reply = `error: ${String(err)}`
          }

          try {
            const out = conn.get_output_stream()
            out.write_all(encoder.encode(reply + "\n"), null)
            out.flush(null)
            conn.close(null)
          } catch {
            // Client already disconnected
          }
        })()
      })
      return true
    })

    service.start()
    this.#socketService = service
  }

  start(config: ShellConfig) {
    const settings = Gtk.Settings.get_default()
    if (settings && config.gtkTheme) {
      settings.gtkThemeName = config.gtkTheme
    }

    const cssPath = config.cssPath || GLib.getenv("SHELL_CSS") || ""
    if (cssPath) {
      this.applyCssFile(cssPath)
    }

    const monitorModel = this.display.get_monitors() as Gio.ListStore
    const [monitors, setMonitors] = createState<Gdk.Monitor[]>(listMonitors(this.display))
    monitorModel.connect("items-changed", () => {
      setMonitors(listMonitors(this.display))
    })

    this.gtkApp.connect("activate", () => {
      this.gtkApp.hold()
      this.#startSocket(config.requestHandler)
      createRoot((dispose) => {
        this.gtkApp.connect("shutdown", () => {
          dispose()
          this.#socketService?.stop()
          this.#socketService?.close()
          try {
            GLib.unlink(SOCKET_PATH)
          } catch {
            // Ignore cleanup failure
          }
        })
        config.main(monitors)
      })
    })

    // Graceful shutdown on SIGINT / SIGTERM (used by `bun dev` and systemd)
    GLibUnix.signal_add(GLib.PRIORITY_DEFAULT, 2, () => {
      this.gtkApp.quit()
      return GLib.SOURCE_REMOVE
    })
    GLibUnix.signal_add(GLib.PRIORITY_DEFAULT, 15, () => {
      this.gtkApp.quit()
      return GLib.SOURCE_REMOVE
    })

    this.gtkApp.run([])
  }
}

export const shellApp = new DesktopShellApp()
export default shellApp
