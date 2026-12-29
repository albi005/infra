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
  defaultSpeakerAtom,
  speakerMutedAtom,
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
import { activePanelAtom, audioPanelRightAtom, togglePanel } from "../services/panels.ts";
import { clockAtom } from "../services/system.ts";
import { bindPress } from "../ui/press.ts";
import { connectSignal, For, gobjectAtom, onCleanup, registry, Show } from "../ui/runtime.ts";
import { bindInstantTooltip } from "../ui/tooltip.ts";
import { notificationState } from "./Notifications.tsx";
import { toggleQuickMenu } from "./QuickMenu.tsx";

const BATTERY_ICONS = [
  "battery_0_bar", "battery_1_bar", "battery_2_bar", "battery_3_bar",
  "battery_4_bar", "battery_5_bar", "battery_6_bar", "battery_full",
] as const;

function batteryIconName(state: AstalBattery.State, percent: number): string {
  if (state === AstalBattery.State.CHARGING || state === AstalBattery.State.FULLY_CHARGED) {
    return "battery_charging_full";
  }
  return BATTERY_ICONS[Math.min(7, Math.max(0, Math.floor((percent + 4) / 15)))]!;
}

const singleLine = (text: string | null | undefined) => (text ?? "").replace(/\s+/g, " ").trim();

function MediaLeft({ monitorIndex, isMultiMonitor }: { monitorIndex: number; isMultiMonitor: boolean }) {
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
            const scroll = new Gtk.EventControllerScroll({ flags: Gtk.EventControllerScrollFlags.VERTICAL });
            onCleanup(
              connectSignal(scroll, "scroll", (_dx: number, dy: number) => {
                if (dy < 0 && player.getCanGoNext()) player.next();
                else if (dy > 0 && player.getCanGoPrevious()) player.previous();
                return true;
              }),
            );
            btn.addController(scroll);
            bindPress(btn, () => { if (player.getCanControl()) player.playPause(); });
          };

          return (
            <box spacing={0}>
              {showControls && (
                <box spacing={0}>
                  <button class="bar-btn media-btn" visible={canPrev} onPress={() => player.previous()}>
                    <label class="icon media-icon" label="skip_previous" />
                  </button>
                  <button class="bar-btn media-btn" visible={canControl} onPress={() => player.playPause()}>
                    <label
                      class="icon media-icon"
                      label={(get) => get(status) === AstalMpris.PlaybackStatus.PLAYING ? "pause" : "play_arrow"}
                    />
                  </button>
                  <button class="bar-btn media-btn" visible={canNext} onPress={() => player.next()}>
                    <label class="icon media-icon" label="skip_next" />
                  </button>
                </box>
              )}

              {showLabel && (
                <button
                  ref={setupLabel}
                  class="bar-btn media-label-btn"
                  visible={(get) => Boolean(singleLine(get(artist)) || singleLine(get(title)))}
                >
                  <box spacing={8}>
                    <label
                      class="media-artist"
                      visible={(get) => Boolean(singleLine(get(artist)))}
                      label={(get) => singleLine(get(artist))}
                      ellipsize={Pango.EllipsizeMode.END}
                      singleLineMode
                      maxWidthChars={24}
                    />
                    <label
                      class="media-title"
                      visible={(get) => Boolean(singleLine(get(title)))}
                      label={(get) => singleLine(get(title))}
                      ellipsize={Pango.EllipsizeMode.END}
                      singleLineMode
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
  return (
    <box class="workspaces" spacing={2}>
      <For each={monitorWorkspacesAtom(monitorName)} key={(ws) => ws.name}>
        {(ws) => (
          <button
            class={(get) => {
              if (get(activeByMonitorAtom)[monitorName] !== ws.name) return "bar-btn ws-btn";
              return `bar-btn ws-btn ${get(focusedMonitorAtom) === monitorName ? "focused" : "active-unfocused"}`;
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

    onCleanup(connectSignal(item, "notify::menu-model", () => popover.setMenuModel(item.getMenuModel())));
    onCleanup(connectSignal(item, "notify::action-group", () => popover.insertActionGroup("dbusmenu", item.getActionGroup())));

    const openMenu = () => {
      if (!item.getMenuModel()) return;
      item.aboutToShow();
      popover.popup();
    };

    bindInstantTooltip(
      btn,
      (get) => get(tooltip) || get(title) || null,
      true,
      gobjectAtom(popover, "visible", (p) => p.getVisible()),
    );

    bindPress(btn, {
      primary: () => (item.getIsMenu() && item.getMenuModel() ? openMenu() : item.activate(0, 0)),
      secondary: openMenu,
    });

    onCleanup(() => popover.unparent());
  };

  return (
    <button ref={setup} class="bar-btn tray-btn">
      <box halign={Gtk.Align.CENTER} valign={Gtk.Align.CENTER}>
        <image visible={(get) => Boolean(get(gicon))} gicon={gicon} pixelSize={16} />
        <label class="icon tray-fallback-icon" visible={(get) => !get(gicon)} label="apps" />
      </box>
    </button>
  );
}

function Volume() {
  const setup = (btn: Gtk.Button) => {
    const scroll = new Gtk.EventControllerScroll({ flags: Gtk.EventControllerScrollFlags.VERTICAL });
    onCleanup(
      connectSignal(scroll, "scroll", (_dx: number, dy: number) => {
        const speaker = registry.get(defaultSpeakerAtom);
        if (speaker) speaker.setVolume(Math.max(0, Math.min(1.5, speaker.getVolume() + (dy < 0 ? 0.05 : -0.05))));
        return true;
      }),
    );
    btn.addController(scroll);

    bindPress(btn, {
      primary: () => {
        const root = btn.getRoot();
        if (root instanceof Gtk.Widget) {
          const [ok, bx] = btn.translateCoordinates(root, 0, 0);
          const barW = root.getWidth();
          const btnW = btn.getWidth();
          if (ok && barW > 0 && btnW > 0) {
            registry.set(audioPanelRightAtom, Math.max(10, Math.round(barW - (bx + btnW / 2) - 140)));
          }
        }
        togglePanel("audio");
      },
      secondary: () => {
        const speaker = registry.get(defaultSpeakerAtom);
        if (speaker) speaker.setMute(!speaker.getMute());
      },
    });
  };

  return (
    <button
      ref={setup}
      visible={(get) => get(defaultSpeakerAtom) !== null}
      class={(get) =>
        `bar-btn vol-btn${get(activePanelAtom) === "audio" ? " open" : ""}${get(speakerMutedAtom) ? " muted" : ""}`
      }
      instantTooltip="Click: audio controls • Right-click: mute • Scroll: volume"
    >
      <box spacing={5}>
        <label
          class="icon vol-icon"
          label={(get) => volumeIconName(get(speakerMutedAtom), Math.round(get(speakerVolumeAtom) * 100))}
        />
        <label class="bar-text" label={(get) => `${Math.round(get(speakerVolumeAtom) * 100)}%`} />
      </box>
    </button>
  );
}

function Battery() {
  return (
    <box
      class={(get) => {
        const p = get(batteryPercentAtom);
        return `bar-item bat-box${p <= 15 ? " critical" : p <= 25 ? " low" : ""}`;
      }}
      visible={batteryPresentAtom}
      spacing={4}
    >
      <label class="icon bat-icon" label={(get) => batteryIconName(get(batteryStateAtom), get(batteryPercentAtom))} />
      <label class="bar-text" label={(get) => `${get(batteryPercentAtom)}%`} />
    </box>
  );
}

function NotificationBell() {
  const { dnd, count, toggleDnd } = notificationState;
  return (
    <button
      class={(get) =>
        `bar-btn bell-btn${get(activePanelAtom) === "notifications" ? " open" : ""}${
          get(dnd) ? " dnd" : get(count) > 0 ? " unread" : ""
        }`
      }
      onPress={{ primary: () => togglePanel("notifications"), secondary: toggleDnd }}
      instantTooltip="Notifications (Right-click: DND)"
    >
      <box spacing={4}>
        <label
          class={(get) => (get(count) > 0 && !get(dnd) ? "icon bell-icon" : "icon icon-outline bell-icon")}
          label={(get) => (get(dnd) ? "notifications_off" : get(count) > 0 ? "notifications_active" : "notifications")}
        />
        <label class="bell-count" visible={(get) => get(count) > 0} label={(get) => String(get(count))} />
      </box>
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
      ref={(win) => onCleanup(() => win.destroy())}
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
          <box class="systray" spacing={0} visible={(get) => get(trayItemsAtom).length > 0}>
            <For each={trayItemsAtom} key={(item) => item.getItemId()}>
              {(item) => <TrayButton item={item} />}
            </For>
          </box>
          <Volume />
          <Battery />
          <NotificationBell />
          <button
            class={(get) => `bar-btn clock-btn${get(activePanelAtom) === "quick" ? " open" : ""}`}
            onPress={toggleQuickMenu}
            instantTooltip="Calendar, Quick Controls & Power (SUPER+X)"
          >
            <label class="bar-text clock-label" label={clockAtom} />
          </button>
        </box>
      </centerbox>
    </window>
  );
}
