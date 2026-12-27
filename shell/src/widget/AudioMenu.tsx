import * as Gtk from "@gtkx/gi/gtk";
import * as Pango from "@gtkx/gi/pango";
import {
  defaultMicAtom,
  defaultSpeakerAtom,
  micMutedAtom,
  speakerMutedAtom,
  speakersAtom,
  speakerVolumeAtom,
  volumeIconName,
} from "../services/astal.ts";
import { audioPanelRightAtom, closePanel } from "../services/panels.ts";
import { spawnDetached } from "../services/system.ts";
import { OverlayPanel } from "../ui/OverlayPanel.tsx";
import { For, gobjectAtom, registry } from "../ui/runtime.ts";

export function AudioMenu({ application }: { application: Gtk.Application }) {
  const toggleMute = () => {
    const speaker = registry.get(defaultSpeakerAtom);
    if (speaker) speaker.setMute(!speaker.getMute());
  };

  const setVolume = (next: number) => {
    const speaker = registry.get(defaultSpeakerAtom);
    if (speaker) speaker.setVolume(Math.max(0.0, Math.min(1.5, next)));
  };

  const toggleMicMute = () => {
    const mic = registry.get(defaultMicAtom);
    if (mic) mic.setMute(!mic.getMute());
  };

  return (
    <OverlayPanel
      panel="audio"
      name="shell-audio-menu"
      application={application}
      marginRight={audioPanelRightAtom}
    >
      <box
        class="drawer-card audio-popover-box"
        orientation={Gtk.Orientation.VERTICAL}
        spacing={10}
        widthRequest={280}
      >
        <box spacing={8} valign={Gtk.Align.CENTER}>
          <button
            class={(get) =>
              `audio-mute-btn${get(speakerMutedAtom) ? " muted" : ""}`
            }
            onPress={toggleMute}
            tooltipText="Toggle mute"
          >
            <label
              class="icon audio-pop-icon"
              label={(get) =>
                volumeIconName(
                  get(speakerMutedAtom),
                  Math.round(get(speakerVolumeAtom) * 100),
                )
              }
            />
          </button>
          <scale
            class="audio-slider"
            hexpand
            min={0}
            max={1.5}
            value={speakerVolumeAtom}
            onChangeValue={setVolume}
          />
          <label
            class="audio-pct"
            label={(get) => `${Math.round(get(speakerVolumeAtom) * 100)}%`}
            widthChars={4}
            xalign={1}
          />
        </box>

        <box
          orientation={Gtk.Orientation.VERTICAL}
          spacing={4}
          visible={(get) => get(speakersAtom).length > 1}
        >
          <label
            class="audio-section-title"
            label="Output"
            halign={Gtk.Align.START}
          />
          <For each={speakersAtom} key={(sink) => sink.getId()}>
            {(sink) => {
              const isDef = gobjectAtom(sink, "is-default", (s) => s.getIsDefault());
              const desc = gobjectAtom(sink, "description", (s) => s.getDescription());
              return (
                <button
                  class={(get) => `audio-sink-btn${get(isDef) ? " active" : ""}`}
                  onPress={() => sink.setIsDefault(true)}
                >
                  <box spacing={6}>
                    <label
                      class="icon audio-sink-check"
                      label={(get) => (get(isDef) ? "check" : "speaker")}
                    />
                    <label
                      label={(get) => get(desc) || sink.getName() || "Speaker"}
                      halign={Gtk.Align.START}
                      ellipsize={Pango.EllipsizeMode.END}
                      hexpand
                    />
                  </box>
                </button>
              );
            }}
          </For>
        </box>

        <box spacing={6} homogeneous>
          <button
            visible={(get) => get(defaultMicAtom) !== null}
            class={(get) => `audio-footer-btn${get(micMutedAtom) ? " muted" : ""}`}
            onPress={toggleMicMute}
          >
            <box spacing={5} halign={Gtk.Align.CENTER}>
              <label
                class="icon audio-footer-icon"
                label={(get) => (get(micMutedAtom) ? "mic_off" : "mic")}
              />
              <label
                label={(get) => (get(micMutedAtom) ? "Mic Muted" : "Mic Live")}
              />
            </box>
          </button>
          <button
            class="audio-footer-btn"
            onPress={() => {
              closePanel();
              spawnDetached(["pavucontrol"]);
            }}
          >
            <box spacing={5} halign={Gtk.Align.CENTER}>
              <label class="icon audio-footer-icon" label="tune" />
              <label label="Mixer" />
            </box>
          </button>
        </box>
      </box>
    </OverlayPanel>
  );
}
