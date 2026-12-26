import app from "ags/gtk4/app"
import { Astal, Gdk, Gtk } from "ags/gtk4"
import GLib from "gi://GLib"
import Pango from "gi://Pango"
import AstalBattery from "gi://AstalBattery"
import AstalMpris from "gi://AstalMpris"
import AstalTray from "gi://AstalTray"
import AstalWp from "gi://AstalWp"
import { createBinding, createComputed, For, onCleanup, With } from "ags"
import { createPoll } from "ags/time"
import { getHyprland } from "../lib/hyprland"
import { notificationState } from "./Notifications"

const HU_DAYS = ["v.", "h.", "k.", "sze.", "cs.", "p.", "szo."]

function formatHungarianClock(): string {
  const dt = GLib.DateTime.new_now_local()
  const datePart = dt.format("%Y. %m. %d.") ?? ""
  // GLib day_of_week: 1 = Monday .. 7 = Sunday -> convert to 0 = Sunday .. 6 = Saturday
  const dayAbbr = HU_DAYS[dt.get_day_of_week() % 7]
  const timePart = dt.format("%H:%M %Z") ?? ""
  return `${datePart}, ${dayAbbr}, ${timePart}`
}

const clockText = createPoll(formatHungarianClock(), 1000, formatHungarianClock)

const mpris = AstalMpris.get_default()
const mprisPlayers = createBinding(mpris, "players")
const activePlayer = mprisPlayers((list) => {
  if (!list || list.length === 0) return null
  return (
    list.find((p) => p.playbackStatus === AstalMpris.PlaybackStatus.PLAYING) ??
    list[0]
  )
})

const wp = AstalWp.get_default()
const battery = AstalBattery.get_default()
const tray = AstalTray.get_default()
const hyprland = getHyprland()

function volumeIconName(muted: boolean, percent: number): string {
  if (muted) return "volume_off"
  if (percent <= 0) return "volume_mute"
  if (percent < 50) return "volume_down"
  return "volume_up"
}

function batteryIconName(state: AstalBattery.State, percent: number): string {
  if (
    state === AstalBattery.State.CHARGING ||
    state === AstalBattery.State.FULLY_CHARGED
  ) {
    return "battery_charging_full"
  }
  if (percent <= 10) return "battery_0_bar"
  if (percent <= 25) return "battery_1_bar"
  if (percent <= 40) return "battery_2_bar"
  if (percent <= 55) return "battery_3_bar"
  if (percent <= 70) return "battery_4_bar"
  if (percent <= 85) return "battery_5_bar"
  if (percent <= 95) return "battery_6_bar"
  return "battery_full"
}

function MediaLeft({
  monitorIndex,
  isMultiMonitor,
}: {
  monitorIndex: number
  isMultiMonitor: boolean
}) {
  return (
    <box class="media-section" spacing={0}>
      <With value={activePlayer}>
        {(player) => {
          if (!player) return <box visible={false} />

          const canPrev = createBinding(player, "canGoPrevious")
          const canControl = createBinding(player, "canControl")
          const canNext = createBinding(player, "canGoNext")
          const status = createBinding(player, "playbackStatus")
          const artist = createBinding(player, "artist")
          const title = createBinding(player, "title")

          const showControls = monitorIndex === 0
          const showLabel = !isMultiMonitor || monitorIndex > 0

          const setupScroll = (btn: Gtk.Button) => {
            const scroll = new Gtk.EventControllerScroll({
              flags: Gtk.EventControllerScrollFlags.VERTICAL,
            })
            scroll.connect("scroll", (_ctrl, _dx, dy) => {
              if (dy < 0 && player.canGoNext) player.next()
              else if (dy > 0 && player.canGoPrevious) player.previous()
              return true
            })
            btn.add_controller(scroll)
          }

          return (
            <box spacing={0}>
              {showControls && (
                <box spacing={0}>
                  <button
                    class="bar-btn media-btn"
                    visible={canPrev}
                    onClicked={() => player.previous()}
                  >
                    <label class="icon media-icon" label="skip_previous" />
                  </button>
                  <button
                    class="bar-btn media-btn"
                    visible={canControl}
                    onClicked={() => player.play_pause()}
                  >
                    <label
                      class="icon media-icon"
                      label={status((s) =>
                        s === AstalMpris.PlaybackStatus.PLAYING ? "pause" : "play_arrow",
                      )}
                    />
                  </button>
                  <button
                    class="bar-btn media-btn"
                    visible={canNext}
                    onClicked={() => player.next()}
                  >
                    <label class="icon media-icon" label="skip_next" />
                  </button>
                </box>
              )}

              {showLabel && (
                <button
                  $={setupScroll}
                  class="bar-btn media-label-btn"
                  visible={createComputed([artist, title], (a, t) => Boolean(a || t))}
                  onClicked={() => {
                    if (player.canControl) player.play_pause()
                  }}
                >
                  <box spacing={8}>
                    <label
                      class="media-artist"
                      visible={artist((a) => Boolean(a))}
                      label={artist((a) => a || "")}
                      ellipsize={Pango.EllipsizeMode.END}
                      maxWidthChars={24}
                    />
                    <label
                      class="media-title"
                      visible={title((t) => Boolean(t))}
                      label={title((t) => t || "")}
                      ellipsize={Pango.EllipsizeMode.END}
                      maxWidthChars={36}
                    />
                  </box>
                </button>
              )}
            </box>
          )
        }}
      </With>
    </box>
  )
}

function Workspaces({ monitorName }: { monitorName: string }) {
  const monitorWorkspaces = hyprland.workspaces((all) =>
    all.filter((w) => w.monitor === monitorName),
  )

  return (
    <box class="workspaces" spacing={2}>
      <For each={monitorWorkspaces}>
        {(ws) => {
          const isFocused = hyprland.activeByMonitor(
            (active) => active[monitorName] === ws.name,
          )
          return (
            <button
              class={isFocused((f) => `bar-btn ws-btn${f ? " focused" : ""}`)}
              onClicked={() => hyprland.focusWorkspace(ws)}
            >
              <label class="ws-label" label={ws.name} />
            </button>
          )
        }}
      </For>
    </box>
  )
}

function TrayButton({ item }: { item: AstalTray.TrayItem }) {
  const gicon = createBinding(item, "gicon")
  const tooltip = createBinding(item, "tooltipMarkup")

  const setup = (btn: Gtk.Button) => {
    const popover = Gtk.PopoverMenu.new_from_model(item.menuModel)
    popover.set_has_arrow(false)
    popover.set_parent(btn)
    if (item.actionGroup) {
      popover.insert_action_group("dbusmenu", item.actionGroup)
    }

    const menuSig = item.connect("notify::menu-model", () => {
      popover.set_menu_model(item.menuModel)
    })
    const actionSig = item.connect("notify::action-group", () => {
      if (item.actionGroup) {
        popover.insert_action_group("dbusmenu", item.actionGroup)
      }
    })

    const rightClick = new Gtk.GestureClick()
    rightClick.set_button(3)
    rightClick.connect("released", () => {
      if (item.menuModel) {
        popover.popup()
      }
    })
    btn.add_controller(rightClick)

    btn.connect("clicked", () => {
      if (item.isMenu && item.menuModel) {
        popover.popup()
      } else {
        item.activate(0, 0)
      }
    })

    onCleanup(() => {
      item.disconnect(menuSig)
      item.disconnect(actionSig)
      popover.unparent()
    })
  }

  return (
    <button $={setup} class="bar-btn tray-btn" tooltipMarkup={tooltip((t) => t || "")}>
      <image gicon={gicon} pixelSize={16} />
    </button>
  )
}

function SysTray() {
  const items = createBinding(tray, "items")
  return (
    <box class="systray" spacing={0} visible={items((list) => list.length > 0)}>
      <For each={items}>{(item) => <TrayButton item={item} />}</For>
    </box>
  )
}

function Volume() {
  const speaker = wp?.audio?.defaultSpeaker
  if (!speaker) return <box visible={false} />

  const volume = createBinding(speaker, "volume")
  const muted = createBinding(speaker, "mute")

  const icon = createComputed([muted, volume], (m, v) =>
    volumeIconName(m, Math.round(v * 100)),
  )
  const label = volume((v) => `${Math.round(v * 100)}%`)

  const setupScroll = (btn: Gtk.Button) => {
    const scroll = new Gtk.EventControllerScroll({
      flags: Gtk.EventControllerScrollFlags.VERTICAL,
    })
    scroll.connect("scroll", (_ctrl, _dx, dy) => {
      const delta = dy < 0 ? 0.05 : -0.05
      const next = Math.max(0.0, Math.min(1.5, speaker.volume + delta))
      speaker.volume = next
      return true
    })
    btn.add_controller(scroll)
  }

  return (
    <button
      $={setupScroll}
      class={muted((m) => `bar-btn vol-btn${m ? " muted" : ""}`)}
      onClicked={() => {
        speaker.mute = !speaker.mute
      }}
    >
      <box spacing={5}>
        <label class="icon vol-icon" label={icon} />
        <label class="bar-text" label={label} />
      </box>
    </button>
  )
}

function Battery() {
  const present = createBinding(battery, "isPresent")
  const percentage = createBinding(battery, "percentage")
  const state = createBinding(battery, "state")

  const pct = percentage((p) => Math.round(p * 100))
  const icon = createComputed([state, pct], (s, p) => batteryIconName(s, p))
  const batClass = pct((p) =>
    p <= 15 ? "bar-item bat-box critical" : p <= 25 ? "bar-item bat-box low" : "bar-item bat-box",
  )

  return (
    <box class={batClass} visible={present} spacing={4}>
      <label class="icon bat-icon" label={icon} />
      <label class="bar-text" label={pct((p) => `${p}%`)} />
    </box>
  )
}

function NotificationBell() {
  const { drawerOpen, dnd, count, toggleDrawer, toggleDnd } = notificationState

  const bellIcon = createComputed([dnd, count], (isDnd, c) =>
    isDnd ? "notifications_off" : c > 0 ? "notifications_active" : "notifications",
  )

  const bellClass = createComputed([drawerOpen, dnd, count], (open, isDnd, c) => {
    const cls = ["bar-btn", "bell-btn"]
    if (open) cls.push("open")
    if (isDnd) cls.push("dnd")
    else if (c > 0) cls.push("unread")
    return cls.join(" ")
  })

  const iconClass = createComputed([dnd, count], (isDnd, c) =>
    c > 0 && !isDnd ? "icon bell-icon" : "icon icon-outline bell-icon",
  )

  const setupRightClick = (btn: Gtk.Button) => {
    const rightClick = new Gtk.GestureClick()
    rightClick.set_button(3)
    rightClick.connect("released", () => toggleDnd())
    btn.add_controller(rightClick)
  }

  return (
    <button
      $={setupRightClick}
      class={bellClass}
      onClicked={toggleDrawer}
      tooltipText="Notifications (Right-click: DND)"
    >
      <box spacing={4}>
        <label class={iconClass} label={bellIcon} />
        <label
          class="bell-count"
          visible={count((c) => c > 0)}
          label={count((c) => String(c))}
        />
      </box>
    </button>
  )
}

function Clock() {
  return (
    <box class="bar-item clock-box">
      <label class="bar-text clock-label" label={clockText} />
    </box>
  )
}

export default function Bar({
  gdkmonitor,
  monitorIndex,
  isMultiMonitor,
}: {
  gdkmonitor: Gdk.Monitor
  monitorIndex: number
  isMultiMonitor: boolean
}) {
  const { TOP, LEFT, RIGHT } = Astal.WindowAnchor
  const monitorName = gdkmonitor.connector || `monitor-${monitorIndex}`

  return (
    <window
      $={(self) => {
        if (self instanceof Gtk.Window) {
          onCleanup(() => self.destroy())
        }
      }}
      visible
      name={`bar-${monitorName}`}
      namespace="ags-bar"
      class="bar-window"
      gdkmonitor={gdkmonitor}
      layer={Astal.Layer.BOTTOM}
      exclusivity={Astal.Exclusivity.EXCLUSIVE}
      anchor={TOP | LEFT | RIGHT}
      heightRequest={27}
      application={app}
    >
      <centerbox class="bar" hexpand>
        <box $type="start" spacing={0}>
          <MediaLeft monitorIndex={monitorIndex} isMultiMonitor={isMultiMonitor} />
        </box>
        <box $type="center" spacing={0}>
          <Workspaces monitorName={monitorName} />
        </box>
        <box $type="end" spacing={0}>
          <SysTray />
          <Volume />
          <Battery />
          <NotificationBell />
          <Clock />
        </box>
      </centerbox>
    </window>
  )
}
