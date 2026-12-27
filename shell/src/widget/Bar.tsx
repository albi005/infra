import * as AstalBattery from "@gtkx/gi/astalbattery";
import * as AstalMpris from "@gtkx/gi/astalmpris";
import type * as AstalTray from "@gtkx/gi/astaltray";
import type * as Gdk from "@gtkx/gi/gdk";
import * as Gtk from "@gtkx/gi/gtk";
import * as LayerShell from "@gtkx/gi/gtk4layershell";
import * as Pango from "@gtkx/gi/pango";
import {
  activePlayerAtom,
  batteryPercentAtom,
  batteryPresentAtom,
  batteryStateAtom,
  defaultMicAtom,
  defaultSpeakerAtom,
  micMutedAtom,
  speakerMutedAtom,
  speakersAtom,
  speakerVolumeAtom,
  trayItemsAtom,
  volumeIconName,
} from "../services/astal.ts";
import {
  activeByMonitorAtom,
  focusedMonitorAtom,
  focusWorkspace,
  monitorWorkspacesAtom,
} from "../services/hyprland.ts";
import { activePanelAtom, togglePanel } from "../services/panels.ts";
import { clockAtom, spawnDetached } from "../services/system.ts";
import { bindPress } from "../ui/press.ts";
import { connectSignal, For, gobjectAtom, onCleanup, registry, Show } from "../ui/runtime.ts";
import { bindInstantTooltip } from "../ui/tooltip.ts";
import { notificationState } from "./Notifications.tsx";
import { toggleQuickMenu } from "./QuickMenu.tsx";

function batteryIconName(state: AstalBattery.State, percent: number): string {
  if (
    state === AstalBattery.State.CHARGING ||
    state === AstalBattery.State.FULLY_CHARGED
  ) {
    return "battery_charging_full";
  }
  if (percent <= 10) return "battery_0_bar";
  if (percent <= 25) return "battery_1_bar";
  if (percent <= 40) return "battery_2_bar";
  if (percent <= 55) return "battery_3_bar";
  if (percent <= 70) return "battery_4_bar";
  if (percent <= 85) return "battery_5_bar";
  if (percent <= 95) return "battery_6_bar";
  return "battery_full";
}

function MediaLeft({
  monitorIndex,
  isMultiMonitor,
}: {
  monitorIndex: number;
  isMultiMonitor: boolean;
}) {
  const showControls = monitorIndex === 0;
  const showLabel = !isMultiMonitor || monitorIndex > 0;

  return (
    <box class="media-section" spacing={0}>
      <Show when={activePlayerAtom}>
        {(player) => {
          const canPrev = gobjectAtom(player, "can-go-previous", (p) => p.getCanGoPrevious());
          const canControl = gobjectAtom(player, "can-control", (p) => p.getCanControl());
          const canNext = gobjectAtom(player, "can-go-next", (p) => p.getCanGoNext());
          const status = gobjectAtom(player, "playback-status", (p) => p.getPlaybackStatus());
          const artist = gobjectAtom(player, "artist", (p) => p.getArtist());
          const title = gobjectAtom(player, "title", (p) => p.getTitle());

          const setupLabel = (btn: Gtk.Button) => {
            const scroll = new Gtk.EventControllerScroll({
              flags: Gtk.EventControllerScrollFlags.VERTICAL,
            });
            onCleanup(
              connectSignal(scroll, "scroll", (_dx: number, dy: number) => {
                if (dy < 0 && player.getCanGoNext()) player.next();
                else if (dy > 0 && player.getCanGoPrevious()) player.previous();
                return true;
              }),
            );
            btn.addController(scroll);
            bindPress(btn, () => {
              if (player.getCanControl()) player.playPause();
            });
          };

          return (
            <box spacing={0}>
              {showControls && (
                <box spacing={0}>
                  <button
                    class="bar-btn media-btn"
                    visible={canPrev}
                    onPress={() => player.previous()}
                  >
                    <label class="icon media-icon" label="skip_previous" />
                  </button>
                  <button
                    class="bar-btn media-btn"
                    visible={canControl}
                    onPress={() => player.playPause()}
                  >
                    <label
                      class="icon media-icon"
                      label={(get) =>
                        get(status) === AstalMpris.PlaybackStatus.PLAYING
                          ? "pause"
                          : "play_arrow"
                      }
                    />
                  </button>
                  <button
                    class="bar-btn media-btn"
                    visible={canNext}
                    onPress={() => player.next()}
                  >
                    <label class="icon media-icon" label="skip_next" />
                  </button>
                </box>
              )}

              {showLabel && (
                <button
                  ref={setupLabel}
                  class="bar-btn media-label-btn"
                  visible={(get) => Boolean(get(artist) || get(title))}
                >
                  <box spacing={8}>
                    <label
                      class="media-artist"
                      visible={(get) => Boolean(get(artist))}
                      label={(get) => get(artist) || ""}
                      ellipsize={Pango.EllipsizeMode.END}
                      maxWidthChars={24}
                    />
                    <label
                      class="media-title"
                      visible={(get) => Boolean(get(title))}
                      label={(get) => get(title) || ""}
                      ellipsize={Pango.EllipsizeMode.END}
                      maxWidthChars={36}
                    />
                  </box>
                </button>
              )}
            </box>
          );
        }}
      </Show>
    </box>
  );
}

function Workspaces({ monitorName }: { monitorName: string }) {
  const monitorWorkspaces = monitorWorkspacesAtom(monitorName);

  return (
    <box class="workspaces" spacing={2}>
      <For each={monitorWorkspaces} key={(ws) => ws.name}>
        {(ws) => (
          <button
            class={(get) => {
              const isActive = get(activeByMonitorAtom)[monitorName] === ws.name;
              if (!isActive) return "bar-btn ws-btn";
              const isFocusedMon = get(focusedMonitorAtom) === monitorName;
              return `bar-btn ws-btn ${isFocusedMon ? "focused" : "active-unfocused"}`;
            }}
            onPress={() => focusWorkspace(ws)}
          >
            <label class="ws-label" label={ws.name} />
          </button>
        )}
      </For>
    </box>
  );
}

function TrayButton({ item }: { item: AstalTray.TrayItem }) {
  const gicon = gobjectAtom(item, "gicon", (i) => i.getGicon());
  const tooltip = gobjectAtom(item, "tooltip-markup", (i) => i.getTooltipMarkup());
  const title = gobjectAtom(item, "title", (i) => i.getTitle());

  const setup = (btn: Gtk.Button) => {
    const popover = Gtk.PopoverMenu.newFromModel(item.getMenuModel());
    popover.setHasArrow(false);
    popover.setParent(btn);
    popover.insertActionGroup("dbusmenu", item.getActionGroup());

    onCleanup(
      connectSignal(item, "notify::menu-model", () => {
        popover.setMenuModel(item.getMenuModel());
      }),
    );
    onCleanup(
      connectSignal(item, "notify::action-group", () => {
        popover.insertActionGroup("dbusmenu", item.getActionGroup());
      }),
    );

    const openMenu = () => {
      if (!item.getMenuModel()) return;
      item.aboutToShow();
      popover.popup();
    };

    bindInstantTooltip(
      btn,
      (get) => get(tooltip) || get(title) || null,
      true,
      () => popover.getVisible(),
    );

    bindPress(btn, {
      primary: () => {
        if (item.getIsMenu() && item.getMenuModel()) {
          openMenu();
        } else {
          item.activate(0, 0);
        }
      },
      secondary: openMenu,
    });

    onCleanup(() => popover.unparent());
  };

  return (
    <button ref={setup} class="bar-btn tray-btn">
      <box halign={Gtk.Align.CENTER} valign={Gtk.Align.CENTER}>
        <image
          visible={(get) => Boolean(get(gicon))}
          gicon={gicon}
          pixelSize={16}
        />
        <label
          class="icon tray-fallback-icon"
          visible={(get) => !get(gicon)}
          label="apps"
        />
      </box>
    </button>
  );
}

function SysTray() {
  return (
    <box
      class="systray"
      spacing={0}
      visible={(get) => get(trayItemsAtom).length > 0}
    >
      <For each={trayItemsAtom} key={(item) => item.getItemId()}>
        {(item) => <TrayButton item={item} />}
      </For>
    </box>
  );
}

function Volume() {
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

  const setupInteractions = (btn: Gtk.MenuButton) => {
    const scroll = new Gtk.EventControllerScroll({
      flags: Gtk.EventControllerScrollFlags.VERTICAL,
    });
    onCleanup(
      connectSignal(scroll, "scroll", (_dx: number, dy: number) => {
        const speaker = registry.get(defaultSpeakerAtom);
        if (!speaker) return true;
        const delta = dy < 0 ? 0.05 : -0.05;
        setVolume(speaker.getVolume() + delta);
        return true;
      }),
    );
    btn.addController(scroll);

    const toggle = btn.getFirstChild() ?? btn;
    bindPress(toggle, {
      primary: () => {
        if (btn.getActive()) btn.popdown();
        else btn.popup();
      },
      secondary: toggleMute,
    });
  };

  return (
    <menubutton
      ref={setupInteractions}
      visible={(get) => get(defaultSpeakerAtom) !== null}
      class={(get) =>
        `bar-menu-btn vol-btn${get(speakerMutedAtom) ? " muted" : ""}`
      }
      instantTooltip="Click: audio controls • Right-click: mute • Scroll: volume"
    >
      <box spacing={5}>
        <label
          class="icon vol-icon"
          label={(get) =>
            volumeIconName(
              get(speakerMutedAtom),
              Math.round(get(speakerVolumeAtom) * 100),
            )
          }
        />
        <label
          class="bar-text"
          label={(get) => `${Math.round(get(speakerVolumeAtom) * 100)}%`}
        />
      </box>

      <popover class="audio-popover" hasArrow={false}>
        <box
          class="audio-popover-box"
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
              onPress={() => spawnDetached(["pavucontrol"])}
            >
              <box spacing={5} halign={Gtk.Align.CENTER}>
                <label class="icon audio-footer-icon" label="tune" />
                <label label="Mixer" />
              </box>
            </button>
          </box>
        </box>
      </popover>
    </menubutton>
  );
}

function Battery() {
  return (
    <box
      class={(get) => {
        const p = get(batteryPercentAtom);
        return p <= 15
          ? "bar-item bat-box critical"
          : p <= 25
            ? "bar-item bat-box low"
            : "bar-item bat-box";
      }}
      visible={batteryPresentAtom}
      spacing={4}
    >
      <label
        class="icon bat-icon"
        label={(get) => batteryIconName(get(batteryStateAtom), get(batteryPercentAtom))}
      />
      <label class="bar-text" label={(get) => `${get(batteryPercentAtom)}%`} />
    </box>
  );
}

function NotificationBell() {
  const { dnd, count, toggleDnd } = notificationState;

  return (
    <button
      class={(get) => {
        const cls = ["bar-btn", "bell-btn"];
        if (get(activePanelAtom) === "notifications") cls.push("open");
        if (get(dnd)) cls.push("dnd");
        else if (get(count) > 0) cls.push("unread");
        return cls.join(" ");
      }}
      onPress={{
        primary: () => togglePanel("notifications"),
        secondary: toggleDnd,
      }}
      instantTooltip="Notifications (Right-click: DND)"
    >
      <box spacing={4}>
        <label
          class={(get) =>
            get(count) > 0 && !get(dnd)
              ? "icon bell-icon"
              : "icon icon-outline bell-icon"
          }
          label={(get) =>
            get(dnd)
              ? "notifications_off"
              : get(count) > 0
                ? "notifications_active"
                : "notifications"
          }
        />
        <label
          class="bell-count"
          visible={(get) => get(count) > 0}
          label={(get) => String(get(count))}
        />
      </box>
    </button>
  );
}

function Clock() {
  return (
    <button
      class={(get) =>
        `bar-btn clock-btn${get(activePanelAtom) === "quick" ? " open" : ""}`
      }
      onPress={toggleQuickMenu}
      instantTooltip="Calendar, Quick Controls & Power (SUPER+X)"
    >
      <label class="bar-text clock-label" label={clockAtom} />
    </button>
  );
}

export default function Bar({
  application,
  monitor,
  monitorIndex,
  isMultiMonitor,
}: {
  application: Gtk.Application;
  monitor: Gdk.Monitor;
  monitorIndex: number;
  isMultiMonitor: boolean;
}) {
  const monitorName = monitor.getConnector() || `monitor-${monitorIndex}`;

  return (
    <window
      ref={(win) => {
        onCleanup(() => win.destroy());
      }}
      visible
      name={`bar-${monitorName}`}
      namespace="shell-bar"
      class="bar-window"
      monitor={monitor}
      layer={LayerShell.Layer.BOTTOM}
      exclusivity="exclusive"
      anchors={["top", "left", "right"]}
      heightRequest={27}
      application={application}
    >
      <centerbox class="bar" hexpand>
        <box slot="start" spacing={0}>
          <MediaLeft monitorIndex={monitorIndex} isMultiMonitor={isMultiMonitor} />
        </box>
        <box slot="center" spacing={0}>
          <Workspaces monitorName={monitorName} />
        </box>
        <box slot="end" spacing={0}>
          <SysTray />
          <Volume />
          <Battery />
          <NotificationBell />
          <Clock />
        </box>
      </centerbox>
    </window>
  );
}
