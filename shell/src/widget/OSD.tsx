import * as Gtk from "@gtkx/gi/gtk";
import * as LayerShell from "@gtkx/gi/gtk4layershell";
import { Effect } from "effect";
import { Atom } from "effect/reactivity";
import {
  defaultMicAtom,
  speakerMutedAtom,
  speakerVolumeAtom,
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

function speakerIcon(muted: boolean, pct: number): string {
  if (muted) return "volume_off";
  if (pct <= 0) return "volume_mute";
  if (pct < 50) return "volume_down";
  return "volume_up";
}

export const showBrightnessOsd = Effect.fn("OSD.showBrightness")(function* () {
  const pct = yield* readBrightnessPercent().pipe(
    Effect.catch(() => Effect.succeed<number | null>(null)),
  );
  if (pct === null) return;
  const icon =
    pct <= 20 ? "brightness_low" : pct <= 65 ? "brightness_medium" : "brightness_high";
  showOsd({
    icon,
    label: `${pct}%`,
    percent: pct,
    muted: false,
  });
});

export function showMicOsd(): void {
  const mic = registry.get(defaultMicAtom);
  if (!mic) return;
  const muted = mic.getMute();
  showOsd({
    icon: muted ? "mic_off" : "mic",
    label: muted ? "Muted" : "Live",
    percent: null,
    muted,
  });
}

const audioOsdKeyAtom = Atom.readable((get) => ({
  pct: Math.round(get(speakerVolumeAtom) * 100),
  muted: get(speakerMutedAtom),
}));

export function OSD({ application }: { application: Gtk.Application }) {
  let armed = false;
  const armTimer = setTimeout(() => {
    armed = true;
  }, 1200);
  onCleanup(() => clearTimeout(armTimer));

  let lastPct: number | null = null;
  let lastMuted: boolean | null = null;

  const unsub = registry.subscribe(
    audioOsdKeyAtom,
    ({ pct, muted }) => {
      if (pct === lastPct && muted === lastMuted) return;
      lastPct = pct;
      lastMuted = muted;
      if (!armed) return;
      showOsd({
        icon: speakerIcon(muted, pct),
        label: muted ? "Muted" : `${pct}%`,
        percent: Math.min(100, Math.max(0, pct)),
        muted,
      });
    },
    { immediate: true },
  );
  onCleanup(unsub);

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
