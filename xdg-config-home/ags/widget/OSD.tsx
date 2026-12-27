import app from "ags/gtk4/app"
import { Astal, Gtk } from "ags/gtk4"
import GLib from "gi://GLib"
import AstalWp from "gi://AstalWp"
import { createState } from "ags"
import { execAsync } from "ags/process"

interface OsdState {
  icon: string
  label: string
  percent: number | null // 0..100, or null to hide bar
  muted: boolean
}

const [visible, setVisible] = createState(false)
const [osd, setOsd] = createState<OsdState>({
  icon: "volume_up",
  label: "",
  percent: 0,
  muted: false,
})

let hideTimer: number | null = null

export function showOsd(next: OsdState, durationMs = 1600) {
  setOsd(next)
  setVisible(true)
  if (hideTimer !== null) {
    GLib.source_remove(hideTimer)
    hideTimer = null
  }
  hideTimer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, durationMs, () => {
    hideTimer = null
    setVisible(false)
    return GLib.SOURCE_REMOVE
  })
}

function speakerIcon(muted: boolean, pct: number): string {
  if (muted) return "volume_off"
  if (pct <= 0) return "volume_mute"
  if (pct < 50) return "volume_down"
  return "volume_up"
}

export async function showBrightnessOsd() {
  try {
    const out = await execAsync(["brightnessctl", "-m"])
    // Format: device,class,cur,pct%,max
    const parts = out.trim().split(",")
    const pctStr = (parts[3] ?? "").replace("%", "")
    const pct = Math.max(0, Math.min(100, Number.parseInt(pctStr, 10) || 0))
    const icon =
      pct <= 20 ? "brightness_low" : pct <= 65 ? "brightness_medium" : "brightness_high"
    showOsd({
      icon,
      label: `${pct}%`,
      percent: pct,
      muted: false,
    })
  } catch {
    // Desktops without a backlight device simply ignore brightness OSD
  }
}

export function showMicOsd() {
  const mic = AstalWp.get_default()?.audio?.defaultMicrophone
  if (!mic) return
  const muted = mic.mute
  showOsd({
    icon: muted ? "mic_off" : "mic",
    label: muted ? "Muted" : "Live",
    percent: null,
    muted,
  })
}

let audioHooked = false

function hookAudioOsd() {
  if (audioHooked) return
  audioHooked = true

  const wp = AstalWp.get_default()
  const speaker = wp?.audio?.defaultSpeaker
  if (!speaker) return

  // Ignore initial PipeWire settle events right after AGS starts
  let armed = false
  GLib.timeout_add(GLib.PRIORITY_DEFAULT, 1200, () => {
    armed = true
    return GLib.SOURCE_REMOVE
  })

  const notifyVolume = () => {
    if (!armed) return
    const pct = Math.round(speaker.volume * 100)
    const muted = speaker.mute
    showOsd({
      icon: speakerIcon(muted, pct),
      label: muted ? "Muted" : `${pct}%`,
      percent: Math.min(100, Math.max(0, pct)),
      muted,
    })
  }

  speaker.connect("notify::volume", notifyVolume)
  speaker.connect("notify::mute", notifyVolume)
}

export function OSD() {
  hookAudioOsd()
  const { BOTTOM } = Astal.WindowAnchor

  return (
    <window
      name="ags-osd"
      namespace="ags-osd"
      class="osd-window"
      layer={Astal.Layer.OVERLAY}
      exclusivity={Astal.Exclusivity.IGNORE}
      keymode={Astal.Keymode.NONE}
      anchor={BOTTOM}
      marginBottom={64}
      visible={visible}
      application={app}
    >
      <box class={osd((s) => `osd-pill${s.muted ? " muted" : ""}`)} spacing={12} valign={Gtk.Align.CENTER}>
        <label class="icon osd-icon" label={osd((s) => s.icon)} />
        <levelbar
          class="osd-bar"
          visible={osd((s) => s.percent !== null)}
          minValue={0}
          maxValue={100}
          value={osd((s) => s.percent ?? 0)}
          valign={Gtk.Align.CENTER}
          widthRequest={140}
        />
        <label class="osd-label" label={osd((s) => s.label)} widthChars={5} xalign={1} />
      </box>
    </window>
  )
}
