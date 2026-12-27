import * as AstalBattery from "@gtkx/gi/astalbattery";
import * as AstalMpris from "@gtkx/gi/astalmpris";
import * as AstalNotifd from "@gtkx/gi/astalnotifd";
import * as AstalTray from "@gtkx/gi/astaltray";
import * as AstalWp from "@gtkx/gi/astalwp";
import { Atom } from "effect/reactivity";
import { gobjectAtom } from "../ui/runtime.ts";

// Lazily instantiated Astal singletons (initialized after Gtk.init())
let _wp: AstalWp.Wp | null | undefined;
let _mpris: AstalMpris.Mpris | undefined;
let _battery: AstalBattery.Device | undefined;
let _tray: AstalTray.Tray | undefined;
let _notifd: AstalNotifd.Notifd | undefined;

export function getWp(): AstalWp.Wp | null {
  if (_wp === undefined) _wp = AstalWp.getDefault();
  return _wp;
}

export function getMpris(): AstalMpris.Mpris {
  if (!_mpris) _mpris = AstalMpris.getDefault();
  return _mpris;
}

export function getBattery(): AstalBattery.Device {
  if (!_battery) _battery = AstalBattery.getDefault();
  return _battery;
}

export function getTray(): AstalTray.Tray {
  if (!_tray) _tray = AstalTray.getDefault();
  return _tray;
}

export function getNotifd(): AstalNotifd.Notifd {
  if (!_notifd) _notifd = AstalNotifd.getDefault();
  return _notifd;
}

// ---------------------------------------------------------------------------
// WirePlumber (Audio) reactive Atoms — auto-tracks async WP connect & sink switch!
// ---------------------------------------------------------------------------

export const audioAtom = Atom.readable((get) => {
  const wp = getWp();
  if (!wp) return null;
  return get(gobjectAtom(wp, "audio", (w) => w.getAudio()));
});

export const defaultSpeakerAtom = Atom.readable((get) => {
  const audio = get(audioAtom);
  if (!audio) return null;
  return get(gobjectAtom(audio, "default-speaker", (a) => a.getDefaultSpeaker()));
});

export const defaultMicAtom = Atom.readable((get) => {
  const audio = get(audioAtom);
  if (!audio) return null;
  return get(gobjectAtom(audio, "default-microphone", (a) => a.getDefaultMicrophone()));
});

export const speakersAtom = Atom.readable((get) => {
  const audio = get(audioAtom);
  if (!audio) return [] as AstalWp.Endpoint[];
  return get(gobjectAtom(audio, "speakers", (a) => a.getSpeakers() ?? []));
});

export const speakerVolumeAtom = Atom.readable((get) => {
  const speaker = get(defaultSpeakerAtom);
  if (!speaker) return 0;
  return get(gobjectAtom(speaker, "volume", (s) => s.getVolume()));
});

export const speakerMutedAtom = Atom.readable((get) => {
  const speaker = get(defaultSpeakerAtom);
  if (!speaker) return false;
  return get(gobjectAtom(speaker, "mute", (s) => s.getMute()));
});

export const micMutedAtom = Atom.readable((get) => {
  const mic = get(defaultMicAtom);
  if (!mic) return false;
  return get(gobjectAtom(mic, "mute", (m) => m.getMute()));
});

// ---------------------------------------------------------------------------
// MPRIS reactive Atoms
// ---------------------------------------------------------------------------

export function volumeIconName(muted: boolean, percent: number): string {
  if (muted) return "volume_off";
  if (percent <= 0) return "volume_mute";
  if (percent < 50) return "volume_down";
  return "volume_up";
}

export const mprisPlayersAtom = Atom.readable((get) => {
  const mpris = getMpris();
  return get(gobjectAtom(mpris, "players", (m) => m.getPlayers() ?? []));
});

export const activePlayerAtom = Atom.readable((get) => {
  const list = get(mprisPlayersAtom);
  if (list.length === 0) return null;
  let playing: AstalMpris.Player | null = null;
  for (const p of list) {
    const st = get(gobjectAtom(p, "playback-status", (pl) => pl.getPlaybackStatus()));
    if (!playing && st === AstalMpris.PlaybackStatus.PLAYING) {
      playing = p;
    }
  }
  return playing ?? list[0] ?? null;
});

// ---------------------------------------------------------------------------
// Battery reactive Atoms
// ---------------------------------------------------------------------------

export const batteryPresentAtom = Atom.readable((get) =>
  get(gobjectAtom(getBattery(), "is-present", (b) => b.getIsPresent())),
);

export const batteryPercentAtom = Atom.readable((get) =>
  Math.round(get(gobjectAtom(getBattery(), "percentage", (b) => b.getPercentage())) * 100),
);

export const batteryStateAtom = Atom.readable((get) =>
  get(gobjectAtom(getBattery(), "state", (b) => b.getState())),
);

// ---------------------------------------------------------------------------
// System Tray reactive Atoms
// ---------------------------------------------------------------------------

export const trayItemsAtom = Atom.readable((get) =>
  get(gobjectAtom(getTray(), "items", (t) => t.getItems() ?? [])),
);

// ---------------------------------------------------------------------------
// Notifications reactive Atoms
// ---------------------------------------------------------------------------

export const notificationsAtom = Atom.readable((get) =>
  get(gobjectAtom(getNotifd(), "notifications", (n) => n.getNotifications() ?? [])),
);

export const dndAtom = Atom.readable((get) =>
  get(gobjectAtom(getNotifd(), "dont-disturb", (n) => n.getDontDisturb())),
);

export const notifCountAtom = Atom.readable((get) => get(notificationsAtom).length);
