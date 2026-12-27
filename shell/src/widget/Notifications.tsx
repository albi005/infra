import Astal from "gi://Astal?version=4.0"
import Gdk from "gi://Gdk?version=4.0"
import Gtk from "gi://Gtk?version=4.0"
import GLib from "gi://GLib"
import Pango from "gi://Pango"
import AstalNotifd from "gi://AstalNotifd"
import { Accessor, createBinding, createComputed, createState, For, onCleanup } from "gnim"
import shellApp from "../lib/app"

const notifd = AstalNotifd.get_default()

const [drawerOpen, setDrawerOpen] = createState(false)
const [popups, setPopups] = createState<AstalNotifd.Notification[]>([])

const allNotifications = createBinding(notifd, "notifications")
const dnd = createBinding(notifd, "dontDisturb")
const count = allNotifications((list) => list.length)

function isCritical(n: AstalNotifd.Notification): boolean {
  return n.urgency === AstalNotifd.Urgency.CRITICAL
}

function timeoutMsFor(n: AstalNotifd.Notification): number {
  if (isCritical(n)) return 0
  if (n.expireTimeout > 0) return n.expireTimeout
  return 5000
}

function removePopup(id: number) {
  setPopups((prev) => prev.filter((n) => n.id !== id))
}

function hasThemeIcon(name?: string | null): boolean {
  if (!name) return false
  const display = Gdk.Display.get_default()
  if (!display) return false
  return Gtk.IconTheme.get_for_display(display).has_icon(name)
}

function fileExists(path?: string | null): boolean {
  if (!path) return false
  const clean = path.startsWith("file://") ? path.slice("file://".length) : path
  return GLib.file_test(clean, GLib.FileTest.EXISTS)
}

function cleanFilePath(path: string): string {
  return path.startsWith("file://") ? path.slice("file://".length) : path
}

function formatTime(unixSeconds: number): string {
  if (!unixSeconds) return ""
  const dt = GLib.DateTime.new_from_unix_local(unixSeconds)
  return dt?.format("%H:%M") ?? ""
}

function isValidPangoMarkup(text: string): boolean {
  try {
    Pango.parse_markup(text, -1, "\0")
    return true
  } catch {
    return false
  }
}

type ResolvedIcon =
  | { kind: "file"; value: string }
  | { kind: "name"; value: string }
  | { kind: "fallback" }

function resolveIcon(n: AstalNotifd.Notification): ResolvedIcon {
  if (n.image) {
    if (fileExists(n.image)) return { kind: "file", value: cleanFilePath(n.image) }
    if (hasThemeIcon(n.image)) return { kind: "name", value: n.image }
  }
  if (n.appIcon) {
    if (fileExists(n.appIcon)) return { kind: "file", value: cleanFilePath(n.appIcon) }
    if (hasThemeIcon(n.appIcon)) return { kind: "name", value: n.appIcon }
  }
  if (n.desktopEntry && hasThemeIcon(n.desktopEntry)) {
    return { kind: "name", value: n.desktopEntry }
  }
  return { kind: "fallback" }
}

let subscribed = false
function ensureSubscribed() {
  if (subscribed) return
  subscribed = true

  notifd.connect("notified", (_, id: number, replaced: boolean) => {
    const n = notifd.get_notification(id)
    if (!n) return
    if (notifd.dontDisturb && !isCritical(n)) return

    setPopups((prev) => {
      if (replaced && prev.some((item) => item.id === id)) {
        return prev.map((item) => (item.id === id ? n : item))
      }
      const filtered = prev.filter((item) => item.id !== id)
      return [n, ...filtered].slice(0, 5)
    })
  })

  notifd.connect("resolved", (_, id: number) => {
    removePopup(id)
  })
}

export function toggleDrawer() {
  setDrawerOpen((open) => !open)
}

export function closeDrawer() {
  setDrawerOpen(false)
}

export function toggleDnd() {
  notifd.dontDisturb = !notifd.dontDisturb
}

export function clearAll() {
  setPopups([])
  for (const n of [...notifd.notifications]) {
    n.dismiss()
  }
}

export const notificationState = {
  drawerOpen,
  dnd,
  count,
  toggleDrawer,
  closeDrawer,
  toggleDnd,
  clearAll,
}

interface CardProps {
  notification: AstalNotifd.Notification
  isToast: boolean
}

function NotificationCard({ notification: n, isToast }: CardProps) {
  const critical = isCritical(n)
  const icon = resolveIcon(n)
  const timestamp = formatTime(n.time)
  const body = (n.body ?? "").trim()
  const bodyMarkup = body.length > 0 && isValidPangoMarkup(body)
  const timeoutMs = isToast ? timeoutMsFor(n) : 0

  let timerId: number | null = null
  let hovered = false

  const clearTimer = () => {
    if (timerId !== null) {
      GLib.source_remove(timerId)
      timerId = null
    }
  }

  const startTimer = () => {
    clearTimer()
    if (timeoutMs <= 0 || hovered) return
    timerId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, timeoutMs, () => {
      timerId = null
      removePopup(n.id)
      if (n.transient) {
        n.dismiss()
      }
      return GLib.SOURCE_REMOVE
    })
  }

  const dismiss = () => {
    clearTimer()
    removePopup(n.id)
    n.dismiss()
  }

  const setupCard = (box: Gtk.Box) => {
    if (isToast && timeoutMs > 0) {
      const motion = new Gtk.EventControllerMotion()
      motion.connect("enter", () => {
        hovered = true
        clearTimer()
      })
      motion.connect("leave", () => {
        hovered = false
        startTimer()
      })
      box.add_controller(motion)
      startTimer()
    }

    // Middle-click (wheel click) or right-click anywhere on the card dismisses it
    const click = new Gtk.GestureClick()
    click.set_button(0)
    click.connect("released", () => {
      const btn = click.get_current_button()
      if (btn === Gdk.BUTTON_MIDDLE || btn === Gdk.BUTTON_SECONDARY) {
        dismiss()
      }
    })
    box.add_controller(click)

    onCleanup(clearTimer)
  }

  return (
    <box
      $={setupCard}
      class={`notif-card${critical ? " critical" : ""}`}
      orientation={Gtk.Orientation.VERTICAL}
      spacing={8}
      hexpand
    >
      <box spacing={10} valign={Gtk.Align.START} hexpand>
        {/* Crisp SVG/file icon or Material Symbol fallback badge */}
        <box
          class={`notif-icon-wrap${icon.kind === "fallback" ? " fallback" : ""}${critical ? " critical" : ""}`}
          valign={Gtk.Align.START}
          halign={Gtk.Align.START}
          hexpand={false}
          widthRequest={38}
          heightRequest={38}
        >
          {icon.kind === "file" && (
            <image file={icon.value} pixelSize={38} halign={Gtk.Align.CENTER} valign={Gtk.Align.CENTER} />
          )}
          {icon.kind === "name" && (
            <image iconName={icon.value} pixelSize={38} halign={Gtk.Align.CENTER} valign={Gtk.Align.CENTER} />
          )}
          {icon.kind === "fallback" && (
            <label
              class={`icon notif-fallback-icon${critical ? " critical" : ""}`}
              label={critical ? "error" : "notifications"}
              halign={Gtk.Align.CENTER}
              valign={Gtk.Align.CENTER}
              widthRequest={38}
              heightRequest={38}
            />
          )}
        </box>

        <box orientation={Gtk.Orientation.VERTICAL} spacing={2} hexpand>
          <box spacing={6} hexpand>
            <label
              class={`notif-app${critical ? " critical" : ""}`}
              label={n.appName || "Notification"}
              halign={Gtk.Align.START}
              xalign={0}
              ellipsize={Pango.EllipsizeMode.END}
              hexpand
            />
            {timestamp !== "" && <label class="notif-time" label={timestamp} />}
            <button
              class="notif-close-btn"
              onClicked={dismiss}
              valign={Gtk.Align.CENTER}
              tooltipText="Dismiss"
            >
              <label class="icon notif-close-icon" label="close" />
            </button>
          </box>

          <label
            class="notif-summary"
            label={n.summary || ""}
            halign={Gtk.Align.START}
            xalign={0}
            wrap
            wrapMode={Pango.WrapMode.WORD_CHAR}
            lines={2}
            ellipsize={Pango.EllipsizeMode.END}
            hexpand
          />

          {body !== "" && (
            <label
              class="notif-body"
              label={body}
              useMarkup={bodyMarkup}
              halign={Gtk.Align.START}
              xalign={0}
              wrap
              wrapMode={Pango.WrapMode.WORD_CHAR}
              lines={4}
              ellipsize={Pango.EllipsizeMode.END}
              hexpand
            />
          )}
        </box>
      </box>

      {n.actions.length > 0 && (
        <box class="notif-actions" spacing={6} homogeneous hexpand>
          {n.actions.map((action) => (
            <button
              class="notif-action-btn"
              hexpand
              onClicked={() => {
                n.invoke(action.id)
                if (isToast) removePopup(n.id)
                if (!n.resident) n.dismiss()
              }}
            >
              <label label={action.label} ellipsize={Pango.EllipsizeMode.END} />
            </button>
          ))}
        </box>
      )}
    </box>
  )
}

export function NotificationPopups({ suppressed }: { suppressed: Accessor<boolean> }) {
  ensureSubscribed()
  const { TOP, RIGHT } = Astal.WindowAnchor
  const visible = createComputed(
    [popups, drawerOpen, suppressed],
    (list, open, sup) => list.length > 0 && !open && !sup,
  )

  return (
    <window
      name="shell-notifications-toasts"
      namespace="shell-notifications"
      class="toast-window"
      layer={Astal.Layer.OVERLAY}
      exclusivity={Astal.Exclusivity.IGNORE}
      keymode={Astal.Keymode.NONE}
      anchor={TOP | RIGHT}
      marginTop={35}
      marginRight={10}
      visible={visible}
      application={shellApp.gtkApp}
    >
      <box
        class="toast-stack"
        orientation={Gtk.Orientation.VERTICAL}
        spacing={8}
        widthRequest={372}
      >
        <For each={popups}>
          {(notification) => <NotificationCard notification={notification} isToast={true} />}
        </For>
      </box>
    </window>
  )
}

export function NotificationDrawer() {
  ensureSubscribed()
  const { TOP, RIGHT } = Astal.WindowAnchor

  const history = allNotifications((list) =>
    [...list].sort((a, b) => (b.time - a.time) || (b.id - a.id)),
  )

  const headerTitle = count((c) => (c > 0 ? `Notifications (${c})` : "Notifications"))
  const emptyText = dnd((isDnd) =>
    isDnd ? "Do Not Disturb is enabled" : "No notifications",
  )

  const setupEscape = (win: Gtk.Widget) => {
    const key = new Gtk.EventControllerKey()
    key.connect("key-pressed", (_ctrl, keyval) => {
      if (keyval === Gdk.KEY_Escape) {
        closeDrawer()
        return true
      }
      return false
    })
    win.add_controller(key)
  }

  return (
    <window
      $={setupEscape}
      name="shell-notifications-drawer"
      namespace="shell-notifications"
      class="drawer-window"
      layer={Astal.Layer.OVERLAY}
      exclusivity={Astal.Exclusivity.IGNORE}
      keymode={Astal.Keymode.ON_DEMAND}
      anchor={TOP | RIGHT}
      marginTop={35}
      marginRight={10}
      visible={drawerOpen}
      application={shellApp.gtkApp}
    >
      <box
        class="drawer-card"
        orientation={Gtk.Orientation.VERTICAL}
        spacing={10}
        widthRequest={392}
      >
        <box class="drawer-header" spacing={8} hexpand>
          <label
            class="drawer-title"
            label={headerTitle}
            halign={Gtk.Align.START}
            hexpand
          />
          <button
            class={dnd((isDnd) => `drawer-pill${isDnd ? " active" : ""}`)}
            onClicked={toggleDnd}
          >
            <label label={dnd((isDnd) => (isDnd ? "DND On" : "DND"))} />
          </button>
          <button
            class="drawer-pill"
            visible={count((c) => c > 0)}
            onClicked={clearAll}
          >
            <label label="Clear" />
          </button>
          <button
            class="drawer-close-btn"
            onClicked={closeDrawer}
            tooltipText="Close"
          >
            <label class="icon drawer-close-icon" label="close" />
          </button>
        </box>

        <label
          class="drawer-empty"
          visible={count((c) => c === 0)}
          label={emptyText}
          halign={Gtk.Align.CENTER}
        />

        <scrolledwindow
          visible={count((c) => c > 0)}
          hscrollbarPolicy={Gtk.PolicyType.NEVER}
          vscrollbarPolicy={Gtk.PolicyType.AUTOMATIC}
          propagateNaturalHeight
          maxContentHeight={540}
        >
          <box orientation={Gtk.Orientation.VERTICAL} spacing={8}>
            <For each={history}>
              {(notification) => <NotificationCard notification={notification} isToast={false} />}
            </For>
          </box>
        </scrolledwindow>
      </box>
    </window>
  )
}
