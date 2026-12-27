import Gdk from "gi://Gdk?version=4.0"
import GLib from "gi://GLib"
import Gio from "gi://Gio"
import Gtk from "gi://Gtk?version=4.0"
import { Accessor, createState, getScope, onCleanup } from "gnim"

export interface PressHandlers {
  primary?: () => void
  secondary?: () => void
  middle?: () => void
}

/**
 * Trigger button/widget actions on mouse-down (`pressed`) instead of mouse-up (`clicked`),
 * while preserving keyboard activation (Space/Enter) on regular `Gtk.Button`s.
 */
export function bindPress(
  widget: Gtk.Widget,
  handlers: (() => void) | PressHandlers,
): void {
  const { primary, secondary, middle } =
    typeof handlers === "function" ? { primary: handlers } : handlers

  const attach = (button: number, fn: () => void, trackPointer = false) => {
    let pointerActive = false
    const click = new Gtk.GestureClick({
      button,
      propagationPhase: Gtk.PropagationPhase.CAPTURE,
    })
    click.connect("pressed", () => {
      if (trackPointer) pointerActive = true
      click.set_state(Gtk.EventSequenceState.CLAIMED)
      fn()
    })
    if (trackPointer) {
      click.connect("end", () => {
        GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
          pointerActive = false
          return GLib.SOURCE_REMOVE
        })
      })
    }
    widget.add_controller(click)
    return () => pointerActive
  }

  if (primary) {
    const keepKeyboard =
      widget instanceof Gtk.Button && !(widget instanceof Gtk.ToggleButton)
    const isPointerActive = attach(Gdk.BUTTON_PRIMARY, primary, keepKeyboard)
    if (keepKeyboard) {
      widget.connect("clicked", () => {
        if (isPointerActive()) return
        primary()
      })
    }
  }
  if (secondary) attach(Gdk.BUTTON_SECONDARY, secondary)
  if (middle) attach(Gdk.BUTTON_MIDDLE, middle)
}

export function onPress(handlers: (() => void) | PressHandlers) {
  return (widget: Gtk.Widget) => bindPress(widget, handlers)
}

export function createPoll<T>(initial: T, intervalMs: number, compute: () => T): Accessor<T> {
  const [value, setValue] = createState<T>(initial)
  const id = GLib.timeout_add(GLib.PRIORITY_DEFAULT, intervalMs, () => {
    setValue(compute())
    return GLib.SOURCE_CONTINUE
  })
  try {
    if (getScope()) onCleanup(() => GLib.source_remove(id))
  } catch {
    // Module-level poll lives for the lifetime of the shell process
  }
  return value
}

export function execAsync(argv: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    try {
      const proc = Gio.Subprocess.new(
        argv,
        Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_PIPE,
      )
      proc.communicate_utf8_async(null, null, (_src, res) => {
        try {
          const [, stdout, stderr] = proc.communicate_utf8_finish(res)
          if (proc.get_successful()) {
            resolve((stdout ?? "").trimEnd())
          } else {
            reject(new Error((stderr ?? "").trim() || `${argv[0]} exited with ${proc.get_exit_status()}`))
          }
        } catch (err) {
          reject(err)
        }
      })
    } catch (err) {
      reject(err)
    }
  })
}
