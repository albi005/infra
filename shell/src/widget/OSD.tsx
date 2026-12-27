import * as Gtk from "@gtkx/gi/gtk";
import * as LayerShell from "@gtkx/gi/gtk4layershell";
import { Atom } from "effect/reactivity";
import {
  defaultMicAtom,
  micMutedAtom,
  speakerMutedAtom,
  speakerVolumeAtom,
  volumeIconName,
} from "../services/astal.ts";
import { readBrightnessPercent } from "../services/system.ts";
import { onCleanup, registry } from "../ui/runtime.ts";

interface OsdState {
  readonly icon: string;
  readonly label: string;
  readonly percent: number | null;
  readonly muted: boolean;
}

const visibleAtom = Atom.make(false).pipe(Atom.keepAlive);
const osdAtom = Atom.make<OsdState>({
  icon: "volume_up",
  label: "",
  percent: 0,
  muted: false,
}).pipe(Atom.keepAlive);

let hideTimer: ReturnType<typeof setTimeout> | null = null;

export function showOsd(next: OsdState, durationMs = 1600): void {
  registry.set(osdAtom, next);
  registry.set(visibleAtom, true);
  if (hideTimer !== null) {
    clearTimeout(hideTimer);
    hideTimer = null;
  }
  hideTimer = setTimeout(() => {
    hideTimer = null;
    registry.set(visibleAtom, false);
  }, durationMs);
}

export async function showBrightnessOsd(): Promise<void> {
  const pct = await readBrightnessPercent();
  if (pct === null) return;
  const icon =
    pct <= 20 ? "brightness_low" : pct <= 65 ? "brightness_medium" : "brightness_high";
  showOsd({
    icon,
    label: `${pct}%`,
    percent: pct,
    muted: false,
  });
}

const audioOsdKeyAtom = Atom.readable((get) => ({
  pct: Math.round(get(speakerVolumeAtom) * 100),
  muted: get(speakerMutedAtom),
}));

const micOsdKeyAtom = Atom.readable((get) => ({
  present: get(defaultMicAtom) !== null,
  muted: get(micMutedAtom),
}));

export function OSD({ application }: { application: Gtk.Application }) {
  let armed = false;
  const armTimer = setTimeout(() => {
    armed = true;
  }, 1200);
  onCleanup(() => clearTimeout(armTimer));

  let lastPct: number | null = null;
  let lastMuted: boolean | null = null;

  onCleanup(
    registry.subscribe(
      audioOsdKeyAtom,
      ({ pct, muted }) => {
        if (pct === lastPct && muted === lastMuted) return;
        lastPct = pct;
        lastMuted = muted;
        if (!armed) return;
        showOsd({
          icon: volumeIconName(muted, pct),
          label: muted ? "Muted" : `${pct}%`,
          percent: Math.min(100, Math.max(0, pct)),
          muted,
        });
      },
      { immediate: true },
    ),
  );

  let lastMicMuted: boolean | null = null;

  onCleanup(
    registry.subscribe(
      micOsdKeyAtom,
      ({ present, muted }) => {
        if (!present || muted === lastMicMuted) return;
        lastMicMuted = muted;
        if (!armed) return;
        showOsd({
          icon: muted ? "mic_off" : "mic",
          label: muted ? "Muted" : "Live",
          percent: null,
          muted,
        });
      },
      { immediate: true },
    ),
  );

  return (
    <window
      name="shell-osd"
      namespace="shell-osd"
      class="osd-window"
      layer={LayerShell.Layer.OVERLAY}
      exclusivity="ignore"
      keyboardMode={LayerShell.KeyboardMode.NONE}
      anchors={["bottom"]}
      marginBottom={64}
      hideOnClose
      visible={visibleAtom}
      application={application}
    >
      <box
        class={(get) => `osd-pill${get(osdAtom).muted ? " muted" : ""}`}
        spacing={12}
        valign={Gtk.Align.CENTER}
      >
        <label class="icon osd-icon" label={(get) => get(osdAtom).icon} />
        <levelbar
          class="osd-bar"
          visible={(get) => get(osdAtom).percent !== null}
          minValue={0}
          maxValue={100}
          value={(get) => get(osdAtom).percent ?? 0}
          valign={Gtk.Align.CENTER}
          widthRequest={140}
        />
        <label
          class="osd-label"
          label={(get) => get(osdAtom).label}
          widthChars={5}
          xalign={1}
        />
      </box>
    </window>
  );
}
