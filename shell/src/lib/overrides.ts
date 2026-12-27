/**
 * Workaround for GJS "Can't convert non-null pointer to JS value" when accessing
 * GList properties on Astal GObjects instead of their get_*() methods.
 */
import AstalMpris from "gi://AstalMpris"
import AstalNotifd from "gi://AstalNotifd"
import AstalTray from "gi://AstalTray"
import AstalWp from "gi://AstalWp"

function snakeify(str: string): string {
  return str
    .replace(/([a-z])([A-Z])/g, "$1_$2")
    .replaceAll("-", "_")
    .toLowerCase()
}

function patch<P extends object>(proto: P, prop: Extract<keyof P, string>) {
  const getter = `get_${snakeify(prop)}`
  Object.defineProperty(proto, prop, {
    get(this: Record<string, () => unknown>) {
      return this[getter]()
    },
  })
}

patch(AstalMpris.Mpris.prototype, "players")
patch(AstalNotifd.Notifd.prototype, "notifications")
patch(AstalNotifd.Notification.prototype, "actions")
patch(AstalTray.Tray.prototype, "items")
patch(AstalWp.Audio.prototype, "speakers")
patch(AstalWp.Audio.prototype, "microphones")
patch(AstalWp.Audio.prototype, "streams")
