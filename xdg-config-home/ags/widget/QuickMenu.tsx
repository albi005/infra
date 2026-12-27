import app from "ags/gtk4/app"
import { Astal, Gdk, Gtk } from "ags/gtk4"
import GLib from "gi://GLib"
import { createState } from "ags"
import { execAsync } from "ags/process"
import { notificationState } from "./Notifications"

const [quickOpen, setQuickOpen] = createState(false)
const [nightlightStatus, setNightlightStatus] = createState("off")
const [confirmAction, setConfirmAction] = createState<"reboot" | "poweroff" | null>(null)

async function refreshNightlight() {
  try {
    const out = (await execAsync(["nightlight", "status"])).trim()
    setNightlightStatus(out || "off")
  } catch {
    setNightlightStatus("off")
  }
}

export function toggleQuickMenu() {
  const next = !quickOpen.get()
  setConfirmAction(null)
  if (next) {
    notificationState.closeDrawer()
    void refreshNightlight()
  }
  setQuickOpen(next)
}

export function closeQuickMenu() {
  setConfirmAction(null)
  setQuickOpen(false)
}

export const quickMenuState = {
  open: quickOpen,
  toggle: toggleQuickMenu,
  close: closeQuickMenu,
}

function runDetached(cmd: string[]) {
  closeQuickMenu()
  void execAsync(cmd).catch((err) => console.error(`command failed (${cmd.join(" ")}):`, err))
}

export function QuickMenu() {
  const { TOP, RIGHT } = Astal.WindowAnchor

  const setupEscape = (win: Gtk.Widget) => {
    const key = new Gtk.EventControllerKey()
    key.connect("key-pressed", (_ctrl, keyval) => {
      if (keyval === Gdk.KEY_Escape) {
        closeQuickMenu()
        return true
      }
      return false
    })
    win.add_controller(key)
  }

  const triggerPower = (action: "reboot" | "poweroff") => {
    if (confirmAction.get() === action) {
      runDetached(["systemctl", action])
    } else {
      setConfirmAction(action)
      GLib.timeout_add(GLib.PRIORITY_DEFAULT, 4000, () => {
        if (confirmAction.get() === action) setConfirmAction(null)
        return GLib.SOURCE_REMOVE
      })
    }
  }

  const toggleNightlight = async () => {
    try {
      await execAsync(["nightlight", "toggle"])
    } finally {
      await refreshNightlight()
    }
  }

  const cycleNightlight = async () => {
    try {
      await execAsync(["nightlight", "cycle"])
    } finally {
      await refreshNightlight()
    }
  }

  const setupNightlightRightClick = (btn: Gtk.Button) => {
    const rightClick = new Gtk.GestureClick()
    rightClick.set_button(3)
    rightClick.connect("released", () => {
      void cycleNightlight()
    })
    btn.add_controller(rightClick)
  }

  return (
    <window
      $={setupEscape}
      name="ags-quick-menu"
      namespace="ags-notifications"
      class="drawer-window"
      layer={Astal.Layer.OVERLAY}
      exclusivity={Astal.Exclusivity.IGNORE}
      keymode={Astal.Keymode.ON_DEMAND}
      anchor={TOP | RIGHT}
      marginTop={35}
      marginRight={10}
      visible={quickOpen}
      application={app}
    >
      <box
        class="drawer-card quick-card"
        orientation={Gtk.Orientation.VERTICAL}
        spacing={12}
        widthRequest={316}
      >
        <Gtk.Calendar class="quick-calendar" />

        {/* Quick toggles */}
        <box class="quick-grid" spacing={8} homogeneous>
          <button
            $={setupNightlightRightClick}
            class={nightlightStatus((s) => `quick-tile${s !== "off" ? " active" : ""}`)}
            onClicked={() => void toggleNightlight()}
            tooltipText="Left-click: toggle • Right-click: cycle temp"
          >
            <box spacing={6} halign={Gtk.Align.CENTER}>
              <label class="icon quick-tile-icon" label="bedtime" />
              <label
                label={nightlightStatus((s) =>
                  s === "off" ? "Night Light" : `Night ${s}`,
                )}
              />
            </box>
          </button>

          <button
            class={notificationState.dnd((d) => `quick-tile${d ? " active" : ""}`)}
            onClicked={() => notificationState.toggleDnd()}
          >
            <box spacing={6} halign={Gtk.Align.CENTER}>
              <label
                class="icon quick-tile-icon"
                label={notificationState.dnd((d) =>
                  d ? "notifications_off" : "notifications",
                )}
              />
              <label label={notificationState.dnd((d) => (d ? "DND On" : "DND"))} />
            </box>
          </button>
        </box>

        {/* Tools */}
        <box class="quick-grid" spacing={8} homogeneous>
          <button
            class="quick-tile"
            onClicked={() => runDetached(["hyprpicker", "-a"])}
          >
            <box spacing={6} halign={Gtk.Align.CENTER}>
              <label class="icon quick-tile-icon" label="colorize" />
              <label label="Color Picker" />
            </box>
          </button>

          <button
            class="quick-tile"
            onClicked={() => runDetached(["imgopt", "--capture"])}
          >
            <box spacing={6} halign={Gtk.Align.CENTER}>
              <label class="icon quick-tile-icon" label="crop" />
              <label label="Image Opt" />
            </box>
          </button>
        </box>

        {/* Power actions (Reboot / Power Off require a confirmation click) */}
        <box class="power-row" spacing={6} homogeneous>
          <button
            class="power-btn"
            onClicked={() => runDetached(["sh", "-c", "pidof hyprlock || hyprlock"])}
            tooltipText="Lock screen"
          >
            <box spacing={4} halign={Gtk.Align.CENTER}>
              <label class="icon power-icon" label="lock" />
              <label label="Lock" />
            </box>
          </button>

          <button
            class="power-btn"
            onClicked={() => runDetached(["systemctl", "suspend"])}
            tooltipText="Suspend"
          >
            <box spacing={4} halign={Gtk.Align.CENTER}>
              <label class="icon power-icon" label="dark_mode" />
              <label label="Sleep" />
            </box>
          </button>

          <button
            class={confirmAction((a) => `power-btn${a === "reboot" ? " confirm" : ""}`)}
            onClicked={() => triggerPower("reboot")}
            tooltipText="Reboot (click twice to confirm)"
          >
            <box spacing={4} halign={Gtk.Align.CENTER}>
              <label class="icon power-icon" label="restart_alt" />
              <label label={confirmAction((a) => (a === "reboot" ? "Sure?" : "Reboot"))} />
            </box>
          </button>

          <button
            class={confirmAction((a) => `power-btn danger${a === "poweroff" ? " confirm" : ""}`)}
            onClicked={() => triggerPower("poweroff")}
            tooltipText="Power off (click twice to confirm)"
          >
            <box spacing={4} halign={Gtk.Align.CENTER}>
              <label class="icon power-icon" label="power_settings_new" />
              <label label={confirmAction((a) => (a === "poweroff" ? "Sure?" : "Off"))} />
            </box>
          </button>
        </box>
      </box>
    </window>
  )
}
