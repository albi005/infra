import * as AstalBattery from "@gtkx/gi/astalbattery";
import * as AstalMpris from "@gtkx/gi/astalmpris";
import * as AstalNotifd from "@gtkx/gi/astalnotifd";
import * as AstalTray from "@gtkx/gi/astaltray";
import * as AstalWp from "@gtkx/gi/astalwp";
import { Atom } from "effect/reactivity";
import { gobjectAtom } from "../ui/runtime.ts";

const lazy = <T>(init: () => T) => {
  let value: T | undefined;
  let initialized = false;
  return () => (initialized ? (value as T) : ((initialized = true), (value = init())));
};

export const getWp = lazy(() => AstalWp.getDefault());
export const getMpris = lazy(() => AstalMpris.getDefault());
export const getBattery = lazy(() => AstalBattery.getDefault());
export const getTray = lazy(() => AstalTray.getDefault());
export const getNotifd = lazy(() => AstalNotifd.getDefault());

// WirePlumber (Audio)
export const audioAtom = Atom.readable((get) => {
  const wp = getWp();
  return wp ? get(gobjectAtom(wp, "audio", (w) => w.getAudio())) : null;
});

export const defaultSpeakerAtom = Atom.readable((get) => {
  const audio = get(audioAtom);
  return audio ? get(gobjectAtom(audio, "default-speaker", (a) => a.getDefaultSpeaker())) : null;
});

export const defaultMicAtom = Atom.readable((get) => {
  const audio = get(audioAtom);
  return audio ? get(gobjectAtom(audio, "default-microphone", (a) => a.getDefaultMicrophone())) : null;
});

export const speakersAtom = Atom.readable((get) => {
  const audio = get(audioAtom);
  return audio ? get(gobjectAtom(audio, "speakers", (a) => a.getSpeakers() ?? [])) : ([] as AstalWp.Endpoint[]);
});

export const speakerVolumeAtom = Atom.readable((get) => {
  const s = get(defaultSpeakerAtom);
  return s ? get(gobjectAtom(s, "volume", (x) => x.getVolume())) : 0;
});

export const speakerMutedAtom = Atom.readable((get) => {
  const s = get(defaultSpeakerAtom);
  return s ? get(gobjectAtom(s, "mute", (x) => x.getMute())) : false;
});

export const micMutedAtom = Atom.readable((get) => {
  const m = get(defaultMicAtom);
  return m ? get(gobjectAtom(m, "mute", (x) => x.getMute())) : false;
});

export function volumeIconName(muted: boolean, percent: number): string {
  if (muted) return "volume_off";
  if (percent <= 0) return "volume_mute";
  return percent < 50 ? "volume_down" : "volume_up";
}

// MPRIS
export const mprisPlayersAtom = Atom.readable((get) =>
  get(gobjectAtom(getMpris(), "players", (m) => m.getPlayers() ?? [])),
);

export const activePlayerAtom = Atom.readable((get) => {
  const list = get(mprisPlayersAtom);
  let playing: AstalMpris.Player | null = null;
  for (const p of list) {
    const st = get(gobjectAtom(p, "playback-status", (pl) => pl.getPlaybackStatus()));
    if (!playing && st === AstalMpris.PlaybackStatus.PLAYING) playing = p;
  }
  return playing ?? list[0] ?? null;
});

// Battery, Tray, Notifications
export const batteryPresentAtom = Atom.readable((get) =>
  get(gobjectAtom(getBattery(), "is-present", (b) => b.getIsPresent())),
);
export const batteryPercentAtom = Atom.readable((get) =>
  Math.round(get(gobjectAtom(getBattery(), "percentage", (b) => b.getPercentage())) * 100),
);
export const batteryStateAtom = Atom.readable((get) =>
  get(gobjectAtom(getBattery(), "state", (b) => b.getState())),
);

export const trayItemsAtom = Atom.readable((get) =>
  get(gobjectAtom(getTray(), "items", (t) => t.getItems() ?? [])),
);

export const notificationsAtom = Atom.readable((get) =>
  get(gobjectAtom(getNotifd(), "notifications", (n) => n.getNotifications() ?? [])),
);
export const dndAtom = Atom.readable((get) =>
  get(gobjectAtom(getNotifd(), "dont-disturb", (n) => n.getDontDisturb())),
);
export const notifCountAtom = Atom.readable((get) => get(notificationsAtom).length);
